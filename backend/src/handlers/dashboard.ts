/**
 * Phase F1 "dashboard" resource-group handler module -- port of `api/dashboard.py`'s single
 * `getDashboardSummary` op, PLUS this revision's R-c extension (`total_balance`/`activity_24h`,
 * plan §8 Phase D/F1, golden test case 25).
 *
 * Per-field DEK-context need (checked against `entities/*.ts`, not assumed):
 *  - `accounts_total`/`active_alarms_count`/`last_sync_at`: plain COUNT/MAX aggregates over
 *    unencrypted columns (`Account.user`, `AlarmDefinition.user`/`status`, `SyncRun.completedAt`,
 *    `ProviderConnection.user`) -- no DEK context needed, no row hydration at all.
 *  - `recent_events`: `Event.eventType`/`sourceType`/`occurredAt`/`account` and
 *    `Account.providerConnection` are ALL plain columns -- selected via MikroORM's `fields`
 *    partial-load (matching `accounts.ts`/`events.ts`'s established "skip DEK entirely when the
 *    response doesn't need an encrypted column" convention), never touching `Event.payload`/
 *    `explanation` (both encrypted, both absent from `RecentEventItem`).
 *  - `upcoming_debits`: `RecurrenceProfile.label`/`amountMean` ARE encrypted
 *    (`EncryptedTextType`/`EncryptedDecimalType`) -- fetched via `queryPerOwner` after an
 *    unencrypted id+owner lookup, mirroring Python's per-row `with_user_dek` loop.
 *  - `total_balance` (R-c): `Account.currency` and `Balance.current` are BOTH encrypted -- there
 *    is no way to compute this without a per-owner DEK context; fanned out via `queryPerOwner`
 *    across the caller's whole scope.
 *  - `activity_24h` (R-c): counts by `Transaction.createdAt` (the plain ORM ingestion timestamp),
 *    not the encrypted `transactionDate` (raw provider-supplied string, inconsistent format) --
 *    deliberate interpretation of "booked/created in the trailing 24h" that keeps this one field
 *    a single unencrypted COUNT across the whole scope, no DEK context, no per-owner fan-out.
 */
import type { RequestHandler } from "express";
import { Decimal } from "decimal.js";

import { Account } from "../entities/accounts.js";
import { AlarmDefinition } from "../entities/alarms.js";
import { Balance } from "../entities/cards.js";
import { Event } from "../entities/events.js";
import { RecurrenceProfile } from "../entities/recurring.js";
import { SyncRun } from "../entities/sync.js";
import { Transaction } from "../entities/transactions.js";
import { getAccessibleScope, queryPerOwner } from "../auth/scope.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

const UPCOMING_WINDOW_DAYS = 7;
const ACTIVITY_WINDOW_HOURS = 24;

export function createDashboardHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { secretKey } = deps;

  const getDashboardSummary: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      // Phase I.5: superadmin is now a normal data user (the _forbid_superadmin pattern this
      // handler used is deleted, per plan §9 item 5 / manifold-rbac-model memory doc). Scope
      // gated on "accounts" R access -- the dashboard's metrics (accounts_total, active_alarms,
      // recent_events, total_balance) are predominantly account-derived, per this handler's own
      // doc comment above; a peer must have at least R on the owner's accounts to see them
      // reflected in their own dashboard summary.
      const scope = await getAccessibleScope(em, user.id, "accounts", "R");
      const scopeIds = [...scope];
      const now = new Date();

      const accountsTotal = await em.count(Account, { user: { $in: scopeIds } } as never);
      const activeAlarmsCount = await em.count(AlarmDefinition, {
        user: { $in: scopeIds },
        status: "active",
      } as never);

      const lastSyncRow = await em.find(
        SyncRun,
        { providerConnection: { user: { $in: scopeIds } } } as never,
        { fields: ["completedAt"] as never, orderBy: { completedAt: "desc" }, limit: 1 },
      );
      const lastSyncAt = lastSyncRow[0]?.completedAt ?? null;

      // -- recent_events: plain columns only, no DEK context (see doc comment above). --
      const eventRows = await em.find(Event, { account: { user: { $in: scopeIds } } } as never, {
        fields: ["id", "eventType", "sourceType", "occurredAt", "recordedAt", "account"] as never,
        orderBy: { occurredAt: "desc", recordedAt: "desc" },
        limit: 5,
      });
      const recentEvents = [];
      for (const ev of eventRows) {
        const acctId = ev.account?.id ?? null;
        let connectionId: string | undefined;
        if (acctId !== null) {
          const acct = await em.findOne(Account, { id: acctId } as never, {
            fields: ["id", "providerConnection"] as never,
          });
          connectionId = acct?.providerConnection?.id ?? undefined;
        }
        recentEvents.push({
          event_type: ev.eventType,
          source_type: ev.sourceType,
          account_id: acctId ?? undefined,
          occurred_at: ev.occurredAt.toISOString(),
          connection_id: connectionId,
        });
      }

      // -- upcoming_debits: label/amount_mean are encrypted -- unencrypted id+owner lookup first,
      // then a per-owner batch fetch/decrypt via queryPerOwner, then reassembled in original
      // (next_predicted_at asc) order (same pattern as `accounts.ts::listAccounts`). --
      const upcomingCutoff = new Date(now.getTime() + UPCOMING_WINDOW_DAYS * 86_400_000);
      const dueRows = await em.find(
        RecurrenceProfile,
        {
          account: { user: { $in: scopeIds } },
          status: "active",
          nextPredictedAt: { $ne: null, $gte: now, $lte: upcomingCutoff },
        } as never,
        {
          fields: ["id", "account.user"] as never,
          populate: ["account"] as never,
          orderBy: { nextPredictedAt: "asc" },
        },
      );
      const orderedProfileIds = dueRows.map((r) => r.id);
      const idsByOwner = new Map<string, string[]>();
      for (const r of dueRows) {
        const ownerId = String(r.account.user.id);
        const bucket = idsByOwner.get(ownerId);
        if (bucket) {
          bucket.push(r.id);
        } else {
          idsByOwner.set(ownerId, [r.id]);
        }
      }
      const upcomingById = new Map<string, ReturnType<typeof serializeUpcoming>>();
      await queryPerOwner(em, idsByOwner.keys(), secretKey, async (ownerEm, ownerId) => {
        const ids = idsByOwner.get(ownerId)!;
        const profiles = await ownerEm.find(RecurrenceProfile, { id: { $in: ids } } as never);
        for (const p of profiles) {
          upcomingById.set(p.id, serializeUpcoming(p));
        }
        return [];
      });
      const upcomingDebits = orderedProfileIds.map((id) => upcomingById.get(id)!);

      // -- total_balance (R-c): Account.currency + Balance.current are both encrypted -- fanned
      // out per owner across the whole scope. --
      const currencyTotals = new Map<string, Decimal>();
      await queryPerOwner(em, scopeIds, secretKey, async (ownerEm, ownerId) => {
        const accounts = await ownerEm.find(Account, { user: ownerId } as never, {
          fields: ["id", "currency"] as never,
        });
        for (const acct of accounts) {
          const balance = await ownerEm.findOne(Balance, { account: acct.id } as never, {
            orderBy: { recordedAt: "desc" },
          });
          if (balance?.current == null) {
            continue;
          }
          const amount = new Decimal(String(balance.current));
          const currency = acct.currency;
          const running = currencyTotals.get(currency);
          currencyTotals.set(currency, running ? running.plus(amount) : amount);
        }
        return [];
      });
      let totalBalance: string | Record<string, string>;
      if (currencyTotals.size <= 1) {
        const [only] = currencyTotals.values();
        totalBalance = (only ?? new Decimal(0)).toString();
      } else {
        totalBalance = Object.fromEntries(
          [...currencyTotals.entries()].map(([cur, val]) => [cur, val.toString()]),
        );
      }

      // -- activity_24h (R-c): plain `createdAt` COUNT, no DEK context. --
      const activityCutoff = new Date(now.getTime() - ACTIVITY_WINDOW_HOURS * 3_600_000);
      const activity24h = await em.count(Transaction, {
        account: { user: { $in: scopeIds } },
        createdAt: { $gte: activityCutoff },
      } as never);

      res.status(200).json({
        accounts_total: accountsTotal,
        active_alarms_count: activeAlarmsCount,
        last_sync_at: lastSyncAt?.toISOString() ?? undefined,
        recent_events: recentEvents,
        upcoming_debits: upcomingDebits,
        total_balance: totalBalance,
        activity_24h: activity24h,
      });
    })().catch(next);
  };

  return {
    routes: [route("get", "/api/v1/dashboard/summary", getDashboardSummary)],
  };
}

function serializeUpcoming(item: RecurrenceProfile) {
  return {
    profile_id: item.id,
    label: item.label ?? undefined,
    next_predicted_at: item.nextPredictedAt?.toISOString() ?? undefined,
    amount_mean: item.amountMean != null ? String(item.amountMean) : undefined,
    confidence: item.confidence != null ? Number(item.confidence) : undefined,
  };
}
