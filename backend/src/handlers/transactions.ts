/**
 * Phase F1 "transactions" resource-group handler module -- port of `api/transactions.py`'s single
 * `listTransactions` operation (top-level `GET /api/v1/transactions`), plus this revision's R-b
 * extension (plan §8 Phase D, `manifold-design-migration.md` line ~302).
 *
 * Parity behavior (not an extension): fans out across the caller's ENTIRE accessible scope, one
 * query per owner under that owner's own DEK context (`auth/scope.ts::queryPerOwner`), decrypting
 * `Transaction`+`Account` together (the join gives `account_display_name`, populated ONLY here --
 * see the contract's `Transaction` schema comment) -- mirrors `transactions.py::list_transactions`
 * exactly, including the existing `account_id`/`status` filters (both push down to SQL: `Account`
 * relation ids and `Transaction.status` are both unencrypted columns).
 *
 * R-b EXTENSION (this revision, flagged per plan §8's changelog-note acceptance item -- NOT ported
 * from Python, which has no equivalent): four more optional query params -- `from`/`to` (date
 * range), `currency`, `search` (free text). The contract's exact param names, verified against
 * `generated/api-types.d.ts`'s `listTransactions` operation: `account_id`, `status`, `from`, `to`,
 * `currency`, `search`. Rationale (plan): server-side filtering avoids the correctness bug of
 * client-side filtering over an unpaginated, capped result set silently dropping matches beyond
 * the cap.
 *
 * Judgment call, explicitly flagged (no Python precedent to follow, contract doesn't say which
 * column `from`/`to` filter): `currency`/`search`/`from`/`to` all target columns that are
 * ENCRYPTED (`Transaction.currency`/`description`/`merchantName`/`transactionDate`), so none of
 * them can be pushed down to a SQL `WHERE` clause the way `account_id`/`status` can -- they're
 * applied in-process, per-owner, AFTER that owner's batch decrypts (still fully "server-side": the
 * filtering happens in this handler, before the response ever reaches the client, which is the
 * actual correctness property R-b is fixing). `from`/`to` are applied against `transaction_date`
 * (the user-facing date the FE's date-range picker targets, per the plan's `Transaction filter
 * toolbar` description), parsed via `Date` -- rows whose `transaction_date` doesn't parse to a
 * valid date are excluded from a date-filtered query rather than silently matching everything,
 * since a non-comparable value can't honestly be said to fall inside a range. `search` does a
 * case-insensitive substring match against `description` OR `merchant_name`.
 */
import type { RequestHandler } from "express";

import { Account } from "../entities/accounts.js";
import { Transaction } from "../entities/transactions.js";
import { getAccessibleScope, queryPerOwner } from "../auth/scope.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

function dec(v: unknown): string | undefined {
  return v === null || v === undefined ? undefined : String(v);
}

function serializeTransaction(item: Transaction, account: Account | null) {
  return {
    id: item.id,
    account_id: account?.id ?? undefined,
    card_id: item.card?.id ?? undefined,
    account_display_name: account?.displayName ?? undefined,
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
    // Item 2b (plan §9 OPEN ITEMS): now exposed -- decrypted here (this runs inside
    // `queryPerOwner`'s per-owner DEK context, same as every other encrypted field above).
    raw_payload: (item.rawPayload as Record<string, unknown> | null | undefined) ?? undefined,
  };
}

function matchesDateRange(
  transactionDate: string | null | undefined,
  from?: string,
  to?: string,
): boolean {
  if (!from && !to) {
    return true;
  }
  if (!transactionDate) {
    return false;
  }
  const parsed = new Date(transactionDate).getTime();
  if (Number.isNaN(parsed)) {
    return false;
  }
  if (from) {
    const fromMs = new Date(from).getTime();
    if (!Number.isNaN(fromMs) && parsed < fromMs) {
      return false;
    }
  }
  if (to) {
    const toMs = new Date(to).getTime();
    if (!Number.isNaN(toMs) && parsed > toMs) {
      return false;
    }
  }
  return true;
}

function matchesSearch(item: Transaction, search?: string): boolean {
  if (!search) {
    return true;
  }
  const needle = search.toLowerCase();
  const haystack = `${item.description ?? ""} ${item.merchantName ?? ""}`.toLowerCase();
  return haystack.includes(needle);
}

export function createTransactionsHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { secretKey } = deps;

  const listTransactions: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const accountId = typeof req.query.account_id === "string" ? req.query.account_id : undefined;
      const status = typeof req.query.status === "string" ? req.query.status : undefined;
      const from = typeof req.query.from === "string" ? req.query.from : undefined;
      const to = typeof req.query.to === "string" ? req.query.to : undefined;
      const currency = typeof req.query.currency === "string" ? req.query.currency : undefined;
      const search = typeof req.query.search === "string" ? req.query.search : undefined;

      const scope = await getAccessibleScope(em, user.id, "transactions", "R");

      const rows: { createdAt: Date; dto: ReturnType<typeof serializeTransaction> }[] = [];
      await queryPerOwner(em, scope, secretKey, async (ownerEm, ownerId) => {
        const accountWhere: Record<string, unknown> = { user: ownerId };
        if (accountId) {
          accountWhere.id = accountId;
        }
        const where: Record<string, unknown> = { account: accountWhere };
        if (status) {
          where.status = status;
        }
        const transactions = await ownerEm.find(Transaction, where as never, {
          populate: ["account"],
          orderBy: { createdAt: "desc" },
        });
        for (const txn of transactions) {
          const account = txn.account ?? null;
          if (currency && txn.currency !== currency) {
            continue;
          }
          if (!matchesDateRange(txn.transactionDate, from, to)) {
            continue;
          }
          if (!matchesSearch(txn, search)) {
            continue;
          }
          rows.push({ createdAt: txn.createdAt, dto: serializeTransaction(txn, account) });
        }
        return [];
      });

      rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      res.status(200).json(rows.map((r) => r.dto));
    })().catch(next);
  };

  return {
    routes: [route("get", "/api/v1/transactions", listTransactions)],
  };
}
