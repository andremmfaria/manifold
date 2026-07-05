/**
 * Phase F1 "accounts" resource-group handler module -- port of `api/accounts.py` (8 operations).
 * Every nested `getAccount*` op follows the same two-phase scope-check pattern Python uses
 * (`_account_or_404` + `_check_access`, ported here as `requireAccountInScope`): phase 1 reads
 * ONLY the unencrypted `id`/`user` columns (via MikroORM's `fields` partial-load option, the same
 * trick `domain/identity-backfill.ts::findUsersWithUnassignedAccounts` already uses) so the
 * existence/ownership check never touches an encrypted column under the wrong DEK context (the
 * caller's own context, opened by `middleware/auth.ts`, is NOT necessarily the resource owner's --
 * peer access via `AccountAccess` grants means those two are often different users). Phase 2, once
 * ownership is confirmed in-scope, re-loads whatever's needed through `withUserDek(ownerId, ...)`
 * so encrypted fields decrypt under the correct key.
 *
 * `listAccounts` fans out across the caller's ENTIRE accessible scope (existing Python behavior,
 * not an extension -- `accounts.py::list_accounts` already merges the caller's own accounts with
 * every account of every owner who granted them access). The per-owner-DEK merge uses
 * `auth/scope.ts::queryPerOwner`, per the plan's explicit instruction and F0's F6 acceptance
 * criterion (never a single cross-owner query decrypted under one shared DEK context). Unlike
 * Python -- which can run ONE SQL query across the whole scope for the raw id/user_id pairs
 * because those columns aren't encrypted, then decrypts row-by-row -- this port does the same raw,
 * unencrypted, whole-scope query for pagination bookkeeping (total count + the one page's account
 * ids, globally ordered by `created_at desc`), then groups just that page's ids by owner and
 * decrypts each owner's batch in one `queryPerOwner` call, then re-assembles the page in its
 * original global order (owner-batch iteration order would otherwise interleave-then-clump
 * multiple owners' rows, losing the `created_at desc` ordering across owners).
 */
import type { RequestHandler } from "express";
import type { EntityManager } from "@mikro-orm/core";
import { Decimal } from "decimal.js";

import { Account } from "../entities/accounts.js";
import { Balance } from "../entities/cards.js";
import { DirectDebit, RecurrenceProfile, StandingOrder } from "../entities/recurring.js";
import { PendingTransaction, Transaction } from "../entities/transactions.js";
import {
  assertInScope,
  getAccessibleScope,
  queryPerOwner,
  resolveOwnerUserId,
} from "../auth/scope.js";
import { withUserDek } from "../auth/dek.js";
import { OutOfScopeError } from "../auth/errors.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

// ---- small serialization helpers, shared by every op in this module --------------------------

/** Decimal-typed encrypted columns decrypt to a `decimal.js` `Decimal` instance (or `null`) --
 *  `String(v)` calls `Decimal#toString()`, which preserves the exact digit string stored (see
 *  `crypto/encrypted-types.ts`'s `EncryptedDecimalType` doc comment on why that fidelity matters). */
function dec(v: unknown): string | undefined {
  return v === null || v === undefined ? undefined : String(v as Decimal);
}

function iso(v: Date | null | undefined): string | undefined {
  return v === null || v === undefined ? undefined : v.toISOString();
}

export function serializeAccount(account: Account, balance: Balance | null) {
  return {
    id: account.id,
    user_id: account.user.id,
    provider_connection_id: account.providerConnection.id,
    provider_account_id: account.providerAccountId,
    account_type: account.accountType,
    currency: account.currency,
    display_name: account.displayName ?? undefined,
    iban: account.iban ?? undefined,
    sort_code: account.sortCode ?? undefined,
    account_number: account.accountNumber ?? undefined,
    identity_id: account.identity?.id ?? undefined,
    is_active: account.isActive,
    current_balance: balance ? dec(balance.current) : undefined,
    balance_currency: balance?.currency ?? undefined,
    created_at: account.createdAt.toISOString(),
    updated_at: account.updatedAt.toISOString(),
  };
}

export function serializeBalance(item: Balance) {
  return {
    id: item.id,
    account_id: item.account?.id ?? undefined,
    card_id: item.card?.id ?? undefined,
    available: dec(item.available),
    current: dec(item.current),
    currency: item.currency ?? undefined,
    overdraft: dec(item.overdraft),
    credit_limit: dec(item.creditLimit),
    as_of: iso(item.asOf),
    recorded_at: item.recordedAt.toISOString(),
    created_at: item.createdAt.toISOString(),
  };
}

function serializeDirectDebit(item: DirectDebit) {
  return {
    id: item.id,
    account_id: item.account.id,
    provider_mandate_id: item.providerMandateId ?? undefined,
    name: item.name,
    status: item.status ?? undefined,
    amount: dec(item.amount),
    currency: item.currency ?? undefined,
    frequency: item.frequency ?? undefined,
    reference: item.reference ?? undefined,
    last_payment_date: item.lastPaymentDate ?? undefined,
    next_payment_date: item.nextPaymentDate ?? undefined,
    next_payment_amount: dec(item.nextPaymentAmount),
    created_at: item.createdAt.toISOString(),
    updated_at: item.updatedAt.toISOString(),
  };
}

function serializeStandingOrder(item: StandingOrder) {
  return {
    id: item.id,
    account_id: item.account.id,
    provider_standing_order_id: item.providerStandingOrderId ?? undefined,
    reference: item.reference ?? undefined,
    status: item.status ?? undefined,
    currency: item.currency ?? undefined,
    frequency: item.frequency ?? undefined,
    first_payment_date: item.firstPaymentDate ?? undefined,
    first_payment_amount: dec(item.firstPaymentAmount),
    next_payment_date: item.nextPaymentDate ?? undefined,
    next_payment_amount: dec(item.nextPaymentAmount),
    final_payment_date: item.finalPaymentDate ?? undefined,
    final_payment_amount: dec(item.finalPaymentAmount),
    previous_payment_date: item.previousPaymentDate ?? undefined,
    previous_payment_amount: dec(item.previousPaymentAmount),
    created_at: item.createdAt.toISOString(),
    updated_at: item.updatedAt.toISOString(),
  };
}

function serializePendingTransaction(item: PendingTransaction) {
  return {
    id: item.id,
    account_id: item.account.id,
    provider_transaction_id: item.providerTransactionId ?? undefined,
    amount: dec(item.amount),
    currency: item.currency ?? undefined,
    description: item.description ?? undefined,
    merchant_name: item.merchantName ?? undefined,
    transaction_date: item.transactionDate ?? undefined,
    created_at: item.createdAt.toISOString(),
  };
}

function serializeRecurrenceProfile(item: RecurrenceProfile) {
  return {
    id: item.id,
    account_id: item.account.id,
    label: item.label ?? undefined,
    merchant_pattern: item.merchantPattern ?? undefined,
    amount_mean: dec(item.amountMean),
    amount_stddev: dec(item.amountStddev),
    cadence_days: item.cadenceDays ?? undefined,
    cadence_stddev:
      item.cadenceStddev !== null && item.cadenceStddev !== undefined
        ? Number(item.cadenceStddev)
        : undefined,
    confidence:
      item.confidence !== null && item.confidence !== undefined
        ? Number(item.confidence)
        : undefined,
    first_seen: iso(item.firstSeen),
    last_seen: iso(item.lastSeen),
    next_predicted_at: iso(item.nextPredictedAt),
    next_predicted_amount: dec(item.nextPredictedAmount),
    status: item.status ?? undefined,
    data_source: item.dataSource ?? undefined,
    created_at: item.createdAt.toISOString(),
    updated_at: item.updatedAt.toISOString(),
  };
}

/** `Transaction.account_display_name` is populated ONLY by the top-level `GET /transactions`
 *  listing (`handlers/transactions.ts`) -- every nested listing here (account/card-scoped) leaves
 *  it unset, per the contract's schema comment (`generated/api-types.d.ts` `Transaction`). */
export function serializeTransaction(item: Transaction) {
  return {
    id: item.id,
    account_id: item.account?.id ?? undefined,
    card_id: item.card?.id ?? undefined,
    provider_transaction_id: item.providerTransactionId,
    status: item.status,
    amount: dec(item.amount),
    currency: item.currency ?? undefined,
    transaction_type: item.transactionType ?? undefined,
    transaction_category: item.transactionCategory ?? undefined,
    description: item.description ?? undefined,
    merchant_name: item.merchantName ?? undefined,
    merchant_category: item.merchantCategory ?? undefined,
    transaction_date: item.transactionDate ?? undefined,
    settled_date: item.settledDate ?? undefined,
    running_balance: dec(item.runningBalance),
    is_recurring_candidate: item.isRecurringCandidate,
    recurrence_profile_id: item.recurrenceProfile?.id ?? undefined,
    created_at: item.createdAt.toISOString(),
    updated_at: item.updatedAt.toISOString(),
  };
}

// ---- scope-row helper (phase 1: unencrypted existence/ownership check) -----------------------

interface AccountScopeRow {
  id: string;
  ownerId: string;
}

/** Loads ONLY `id`/`user` (both unencrypted) -- safe to call with no DEK context active at all,
 *  which matters here because the caller's own DEK context (opened by `middleware/auth.ts`) is
 *  not necessarily the resource owner's. Returns `null` if the account doesn't exist. */
async function loadAccountScopeRow(
  em: EntityManager,
  accountId: string,
): Promise<AccountScopeRow | null> {
  const row = await em.findOne(Account, { id: accountId } as never, { fields: ["id", "user"] });
  if (row === null) {
    return null;
  }
  const ownerId = resolveOwnerUserId(row);
  if (ownerId === null) {
    return null;
  }
  return { id: row.id, ownerId };
}

/** Phase 1 + scope assertion combined -- every nested op in this module calls this first. Throws
 *  `OutOfScopeError` (404, never 403) for both "doesn't exist" and "exists but not in my scope",
 *  matching Python's `_account_or_404`/`_check_access` pair, which both raise the identical
 *  `404 {"error": "not_found"}` shape. Hardcodes `"R"` -- every current caller in this module is a
 *  GET (accounts has no per-account PATCH/DELETE) -- a future write endpoint on a single account
 *  should NOT reuse this helper as-is without passing its own `"RW"` requirement through. */
async function requireAccountInScope(
  em: EntityManager,
  currentUserId: string,
  accountId: string,
): Promise<AccountScopeRow> {
  const row = await loadAccountScopeRow(em, accountId);
  if (row === null) {
    throw new OutOfScopeError();
  }
  const scope = await getAccessibleScope(em, currentUserId, "accounts", "R");
  assertInScope(scope, row.ownerId);
  return row;
}

export function createAccountsHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { secretKey } = deps;

  const listAccounts: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const page = Math.max(1, Number(req.query.page ?? 1));
      const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size ?? 50)));

      const scope = await getAccessibleScope(em, user.id, "accounts", "R");
      const scopeIds = [...scope];

      const total = await em.count(Account, { user: { $in: scopeIds } } as never);
      const pageRows = await em.find(Account, { user: { $in: scopeIds } } as never, {
        fields: ["id", "user"],
        orderBy: { createdAt: "desc" },
        offset: (page - 1) * pageSize,
        limit: pageSize,
      });

      const idsByOwner = new Map<string, string[]>();
      for (const row of pageRows) {
        const ownerId = resolveOwnerUserId(row)!;
        const bucket = idsByOwner.get(ownerId);
        if (bucket) {
          bucket.push(row.id);
        } else {
          idsByOwner.set(ownerId, [row.id]);
        }
      }

      const serializedById = new Map<string, ReturnType<typeof serializeAccount>>();
      await queryPerOwner(em, idsByOwner.keys(), secretKey, async (ownerEm, ownerId) => {
        const ids = idsByOwner.get(ownerId)!;
        const accounts = await ownerEm.find(Account, { id: { $in: ids } } as never);
        for (const account of accounts) {
          const balance = await ownerEm.findOne(Balance, { account: account.id } as never, {
            orderBy: { recordedAt: "desc" },
          });
          serializedById.set(account.id, serializeAccount(account, balance));
        }
        return [];
      });

      const items = pageRows
        .map((row) => serializedById.get(row.id))
        .filter((v): v is ReturnType<typeof serializeAccount> => v !== undefined);
      res.status(200).json({ items, total, page, page_size: pageSize });
    })().catch(next);
  };

  // Phase I.11 (plan §9 item 11): cross-account balance-history aggregate, resolving the Overview
  // chart's Phase 4 open question in favor of a real endpoint. MUST be registered (see the routes
  // array below) BEFORE `/api/v1/accounts/:account_id` -- Express matches route patterns in
  // registration order, so "balance-history" would otherwise be captured as an `account_id` path
  // param by the earlier-registered param route.
  const getBalanceHistory: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const from = typeof req.query.from === "string" ? req.query.from : undefined;
      const to = typeof req.query.to === "string" ? req.query.to : undefined;
      const DEFAULT_WINDOW_DAYS = 90;
      const toDate = to ? new Date(to) : new Date();
      const fromDate = from
        ? new Date(from)
        : new Date(toDate.getTime() - DEFAULT_WINDOW_DAYS * 86_400_000);

      const scope = await getAccessibleScope(em, user.id, "accounts", "R");
      const scopeIds = [...scope];

      // Account.currency and Balance.current are BOTH encrypted (same finding as
      // dashboard.ts's total_balance) -- fanned out per owner, never a single cross-owner query
      // decrypted under one shared DEK context.
      type AccountSeries = { currency: string; points: Array<{ date: string; amount: Decimal }> };
      const seriesByAccount = new Map<string, AccountSeries>();
      await queryPerOwner(em, scopeIds, secretKey, async (ownerEm, ownerId) => {
        const accounts = await ownerEm.find(Account, { user: ownerId } as never, {
          fields: ["id", "currency"] as never,
        });
        for (const acct of accounts) {
          const balances = await ownerEm.find(
            Balance,
            { account: acct.id, recordedAt: { $gte: fromDate, $lte: toDate } } as never,
            { orderBy: { recordedAt: "asc" } },
          );
          const points: Array<{ date: string; amount: Decimal }> = [];
          for (const bal of balances) {
            if (bal.current == null) continue;
            // Bucket by calendar day -- later same-day snapshots overwrite earlier ones (rows are
            // ordered ascending), matching "most recent balance as of that day".
            const date = bal.recordedAt.toISOString().slice(0, 10);
            const amount = new Decimal(String(bal.current));
            if (points.length > 0 && points[points.length - 1].date === date) {
              points[points.length - 1] = { date, amount };
            } else {
              points.push({ date, amount });
            }
          }
          if (points.length > 0) {
            seriesByAccount.set(acct.id, { currency: acct.currency, points });
          }
        }
        return [];
      });

      // Union of every distinct date any account has a snapshot on, sorted ascending.
      const allDates = new Set<string>();
      for (const series of seriesByAccount.values()) {
        for (const p of series.points) allDates.add(p.date);
      }
      const sortedDates = [...allDates].sort();

      // Forward-fill: for each date, each account contributes its most recent balance AS OF that
      // date (carried forward from its last snapshot), and contributes nothing before its first.
      const cursors = new Map<string, number>(); // account id -> index of its current point
      for (const id of seriesByAccount.keys()) cursors.set(id, -1);

      const totalsByDate: Array<{ date: string; totals: Map<string, Decimal> }> = [];
      for (const date of sortedDates) {
        const totals = new Map<string, Decimal>();
        for (const [acctId, series] of seriesByAccount) {
          let idx = cursors.get(acctId)!;
          while (idx + 1 < series.points.length && series.points[idx + 1].date <= date) {
            idx += 1;
          }
          cursors.set(acctId, idx);
          if (idx < 0) continue; // no snapshot yet as of this date
          const point = series.points[idx];
          const running = totals.get(series.currency);
          totals.set(series.currency, running ? running.plus(point.amount) : point.amount);
        }
        totalsByDate.push({ date, totals });
      }

      const result = totalsByDate.flatMap(({ date, totals }) =>
        [...totals.entries()].map(([currency, total]) => ({
          date,
          currency,
          total: total.toString(),
        })),
      );
      res.status(200).json(result);
    })().catch(next);
  };

  const getAccount: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const accountId = String(req.params.account_id);
      const { ownerId } = await requireAccountInScope(em, user.id, accountId);

      const dto = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const account = await ownerEm.findOne(Account, { id: accountId } as never);
        if (account === null) {
          throw new OutOfScopeError();
        }
        const balance = await ownerEm.findOne(Balance, { account: account.id } as never, {
          orderBy: { recordedAt: "desc" },
        });
        return serializeAccount(account, balance);
      });
      res.status(200).json(dto);
    })().catch(next);
  };

  const getAccountBalances: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const accountId = String(req.params.account_id);
      const { ownerId } = await requireAccountInScope(em, user.id, accountId);
      const from = typeof req.query.from === "string" ? req.query.from : undefined;
      const to = typeof req.query.to === "string" ? req.query.to : undefined;

      const items = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const where: Record<string, unknown> = { account: accountId };
        const recordedAt: Record<string, string> = {};
        if (from) recordedAt.$gte = from;
        if (to) recordedAt.$lte = to;
        if (Object.keys(recordedAt).length > 0) {
          where.recordedAt = recordedAt;
        }
        const rows = await ownerEm.find(Balance, where as never, {
          orderBy: { recordedAt: "desc" },
        });
        return rows.map(serializeBalance);
      });
      res.status(200).json(items);
    })().catch(next);
  };

  const getAccountDirectDebits: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const accountId = String(req.params.account_id);
      const { ownerId } = await requireAccountInScope(em, user.id, accountId);

      const items = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const rows = await ownerEm.find(DirectDebit, { account: accountId } as never, {
          orderBy: { createdAt: "desc" },
        });
        return rows.map(serializeDirectDebit);
      });
      res.status(200).json(items);
    })().catch(next);
  };

  const getAccountPendingTransactions: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const accountId = String(req.params.account_id);
      const { ownerId } = await requireAccountInScope(em, user.id, accountId);

      const items = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const rows = await ownerEm.find(PendingTransaction, { account: accountId } as never);
        return rows.map(serializePendingTransaction);
      });
      res.status(200).json(items);
    })().catch(next);
  };

  const getAccountRecurrenceProfiles: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      // Phase I.5: the `_forbid_superadmin`-style gate this handler used to have (superadmin
      // always 403s here) is deleted -- superadmin is now a normal data user (plan §9 item 5 /
      // manifold-rbac-model memory doc), consistent with the other 5 modules that had the same
      // pattern deleted.
      const accountId = String(req.params.account_id);
      const { ownerId } = await requireAccountInScope(em, user.id, accountId);
      const page = Math.max(1, Number(req.query.page ?? 1));
      const pageSize = Math.min(200, Math.max(1, Number(req.query.page_size ?? 50)));

      const { items, total } = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const total = await ownerEm.count(RecurrenceProfile, { account: accountId } as never);
        const rows = await ownerEm.find(RecurrenceProfile, { account: accountId } as never, {
          orderBy: { createdAt: "desc" },
          offset: (page - 1) * pageSize,
          limit: pageSize,
        });
        return { items: rows.map(serializeRecurrenceProfile), total };
      });
      res.status(200).json({ items, total, page, page_size: pageSize });
    })().catch(next);
  };

  const getAccountStandingOrders: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const accountId = String(req.params.account_id);
      const { ownerId } = await requireAccountInScope(em, user.id, accountId);

      const items = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const rows = await ownerEm.find(StandingOrder, { account: accountId } as never, {
          orderBy: { createdAt: "desc" },
        });
        return rows.map(serializeStandingOrder);
      });
      res.status(200).json(items);
    })().catch(next);
  };

  const getAccountTransactions: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const accountId = String(req.params.account_id);
      const { ownerId } = await requireAccountInScope(em, user.id, accountId);

      const items = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const rows = await ownerEm.find(Transaction, { account: accountId } as never, {
          orderBy: { createdAt: "desc" },
        });
        return rows.map(serializeTransaction);
      });
      res.status(200).json(items);
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/accounts", listAccounts),
      // Must precede `/:account_id` -- see getBalanceHistory's doc comment above.
      route("get", "/api/v1/accounts/balance-history", getBalanceHistory),
      route("get", "/api/v1/accounts/:account_id", getAccount),
      route("get", "/api/v1/accounts/:account_id/balances", getAccountBalances),
      route("get", "/api/v1/accounts/:account_id/direct-debits", getAccountDirectDebits),
      route("get", "/api/v1/accounts/:account_id/pending", getAccountPendingTransactions),
      route(
        "get",
        "/api/v1/accounts/:account_id/recurrence-profiles",
        getAccountRecurrenceProfiles,
      ),
      route("get", "/api/v1/accounts/:account_id/standing-orders", getAccountStandingOrders),
      route("get", "/api/v1/accounts/:account_id/transactions", getAccountTransactions),
    ],
  };
}
