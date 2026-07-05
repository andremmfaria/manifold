import type { EntityManager } from "@mikro-orm/core";

import { Account, ProviderConnection } from "../../entities/accounts.js";
import { Balance } from "../../entities/cards.js";
import { SyncRun } from "../../entities/sync.js";
import type { EvalContext } from "./types.js";

/**
 * Node port of `AlarmEvaluatorService._build_context` / `_load_latest_balance` /
 * `_load_latest_sync_run` (`domain/alarm_evaluator.py`).
 *
 * Balance context = `Balance.current` (NOT `.available`) -- verified against source; the plan's
 * own emphasis on this ("NOT .available") reflects that `.available` is the more obviously
 * "current spendable amount"-sounding field and an easy field to reach for by mistake here.
 * Latest row = `ORDER BY recorded_at DESC, created_at DESC LIMIT 1` (both keys, in that order --
 * `recorded_at` alone is not unique enough when a sync writes multiple balance rows in the same
 * tick). Currency fallback: `balance.currency || account.currency`.
 *
 * `for_duration_minutes` is confirmed dead in this engine (store/API-field only, per source
 * inspection of `alarm_evaluator.py` and `alarm_engine/*.py` -- neither reads it) and is
 * deliberately absent from this context.
 */
export async function loadLatestBalance(
  em: EntityManager,
  accountId: string,
): Promise<Balance | null> {
  const [balance] = await em.find(
    Balance,
    { account: accountId },
    { orderBy: [{ recordedAt: "DESC" }, { createdAt: "DESC" }], limit: 1 },
  );
  return balance ?? null;
}

export async function loadLatestSyncRun(
  em: EntityManager,
  providerConnectionId: string,
): Promise<SyncRun | null> {
  const [syncRun] = await em.find(
    SyncRun,
    { providerConnection: providerConnectionId },
    { orderBy: [{ createdAt: "DESC" }], limit: 1 },
  );
  return syncRun ?? null;
}

export async function buildContext(em: EntityManager, account: Account): Promise<EvalContext> {
  const [balance, connection, syncRun] = await Promise.all([
    loadLatestBalance(em, account.id),
    em.findOne(ProviderConnection, { id: account.providerConnection.id }),
    loadLatestSyncRun(em, account.providerConnection.id),
  ]);

  return {
    account: {
      id: account.id,
      balance: balance !== null ? (balance.current ?? null) : null,
      currency:
        balance !== null && balance.currency !== null && balance.currency !== undefined
          ? balance.currency
          : (account.currency ?? null),
    },
    sync_run: {
      status: syncRun !== null ? syncRun.status : null,
      error_code: syncRun !== null ? (syncRun.errorCode ?? null) : null,
    },
    provider_connection: {
      auth_status: connection !== null ? connection.authStatus : null,
      consent_expires_at: connection !== null ? (connection.consentExpiresAt ?? null) : null,
    },
  };
}
