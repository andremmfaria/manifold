import type { EntityManager } from "@mikro-orm/core";

import { legacyDedupHash } from "../db/dedup.js";
import { upsertEntity } from "../db/upsert.js";
import { Account, type ProviderConnection } from "../entities/accounts.js";
import { Event } from "../entities/events.js";
import { PendingTransaction, Transaction } from "../entities/transactions.js";
import { SyncRun } from "../entities/sync.js";
import { computeContentHash, computeTier1Hash } from "./transaction-fingerprint.js";
import { intervalToMinutes } from "./sync-schedule.js";

/**
 * Node port of the DB-facing business logic in `manifold.domain.sync_engine`
 * (`backend/src/manifold/domain/sync_engine.py`). This phase (E) ports only the pieces that
 * don't require the provider registry or HTTP/job-queue plumbing (those land in Phase F):
 * legacy/Tier-1 transaction dedup (`_sync_transactions`), the delete+reinsert pending-transaction
 * sweep (`_sync_pending`), the Redis sync lock's key/ttl contract (client itself lands Phase F2),
 * `interval_to_minutes` auto-sync gating (`sync_all_active`'s per-connection skip logic), and the
 * `SyncRun` queued/running/success/failed lifecycle. Account/balance/card upsert and the
 * provider-fetch orchestration loop are Phase F (they need `registry`/`ProviderConnectionContext`,
 * neither of which exists yet) -- `_sync_accounts`'s one Phase-E-relevant detail (`created_at`
 * excluded from the upsert's update set) is already handled by Phase C's `upsertEntity`
 * (`db/upsert.ts`, hardcoded `createdAt` exclusion), so callers just use that directly rather
 * than this module wrapping it a second time.
 */

// ---------------------------------------------------------------------------
// Redis sync lock -- key/ttl contract only; the actual Redis client is Phase F2.
// ---------------------------------------------------------------------------

/** `tasks/_locks.py`'s `acquire_lock`/`release_lock` prepend `manifold:` to whatever key string
 *  is passed; `sync_engine.py`'s `sync_all_active` always calls them with `f"sync:{connection_id}"`
 *  -- so the full, load-bearing Redis key is `manifold:sync:{connection_id}`. */
export const SYNC_LOCK_TTL_SECONDS = 300;

export function syncLockKey(connectionId: string): string {
  return `manifold:sync:${connectionId}`;
}

/**
 * Injectable lock interface -- `tasks/_locks.py`'s `acquire_lock`/`release_lock` shape
 * (`set NX EX` / `delete`), so a real Redis-backed implementation can be swapped in wherever
 * Phase F2 wires up the actual client, and a fake/no-op implementation can be used in tests
 * without a Redis dependency.
 */
export interface SyncLock {
  /** Returns `true` if the lock was acquired (mirrors `SET key val NX EX ttl` truthiness). */
  acquire(key: string, ttlSeconds: number): Promise<boolean>;
  release(key: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Auto-sync interval gating -- `sync_engine.py::sync_all_active`'s per-connection skip logic.
// ---------------------------------------------------------------------------

export interface AutoSyncGateInput {
  /** The connection's `config.sync_interval` value (raw string, may be absent/unknown). */
  syncInterval: string | null | undefined;
  lastSyncAt: Date | null | undefined;
  now?: Date;
}

/**
 * Returns whether an active/inactive connection is due for an automatic sync right now.
 *
 * Mirrors `sync_all_active`'s gating exactly: `interval_to_minutes(None) -> None` means
 * "manual" -- manual connections are NEVER auto-synced, regardless of `last_sync_at`. A
 * connection with no prior sync (`last_sync_at is None`) is always due. Otherwise, due once
 * `elapsed minutes >= interval minutes` (Python skips when `elapsed < interval_mins`, i.e.
 * syncs when `elapsed >= interval_mins`).
 */
export function shouldAutoSync(input: AutoSyncGateInput): boolean {
  const intervalMinutes = intervalToMinutes(input.syncInterval);
  if (intervalMinutes === null) {
    return false;
  }
  if (!input.lastSyncAt) {
    return true;
  }
  const now = input.now ?? new Date();
  const elapsedMinutes = (now.getTime() - input.lastSyncAt.getTime()) / 60_000;
  return elapsedMinutes >= intervalMinutes;
}

// ---------------------------------------------------------------------------
// SyncRun lifecycle -- queued -> running -> success|failed only.
// ---------------------------------------------------------------------------

export type SyncRunStatus = "queued" | "running" | "success" | "failed";

const VALID_SYNC_RUN_TRANSITIONS: Readonly<Record<SyncRunStatus, readonly SyncRunStatus[]>> = {
  queued: ["running"],
  running: ["success", "failed"],
  success: [],
  failed: [],
};

export class InvalidSyncRunTransitionError extends Error {
  constructor(from: string, to: SyncRunStatus) {
    super(`cannot transition SyncRun from "${from}" to "${to}"`);
    this.name = "InvalidSyncRunTransitionError";
  }
}

function transitionSyncRun(run: SyncRun, next: SyncRunStatus): void {
  const current = run.status as SyncRunStatus;
  const allowed = VALID_SYNC_RUN_TRANSITIONS[current];
  if (allowed === undefined || !allowed.includes(next)) {
    throw new InvalidSyncRunTransitionError(current, next);
  }
  run.status = next;
}

/** `_adopt_or_create_run`'s INSERT branch: a fresh `SyncRun` created `status="queued"`. */
export function createQueuedSyncRun(em: EntityManager, connection: ProviderConnection): SyncRun {
  return em.create(SyncRun, {
    providerConnection: connection,
    status: "queued",
  });
}

/** `sync_connection`: `run.started_at = now(); run.status = "running"`. */
export function markSyncRunRunning(run: SyncRun, startedAt: Date = new Date()): void {
  transitionSyncRun(run, "running");
  run.startedAt = startedAt;
}

export interface SyncRunSuccessSummary {
  accountsSynced: number;
  transactionsSynced: number;
  newTransactions: number;
}

/** `sync_connection`'s success path: counts + `status="success"`, on the eventual `commit()`. */
export function markSyncRunSuccess(
  run: SyncRun,
  summary: SyncRunSuccessSummary,
  completedAt: Date = new Date(),
): void {
  transitionSyncRun(run, "success");
  run.accountsSynced = summary.accountsSynced;
  run.transactionsSynced = summary.transactionsSynced;
  run.newTransactions = summary.newTransactions;
  run.completedAt = completedAt;
}

export interface SyncRunFailure {
  errorCode: string;
  errorDetail?: unknown;
}

/** `_fail_run`: `status="failed"` + error fields + `completed_at`. */
export function markSyncRunFailed(
  run: SyncRun,
  failure: SyncRunFailure,
  completedAt: Date = new Date(),
): void {
  transitionSyncRun(run, "failed");
  run.errorCode = failure.errorCode;
  run.errorDetail = failure.errorDetail ?? null;
  run.completedAt = completedAt;
}

// ---------------------------------------------------------------------------
// Transaction dedup sync -- `_sync_transactions`.
// ---------------------------------------------------------------------------

/**
 * The subset of a provider transaction DTO `_sync_transactions` reads. `amount`/`runningBalance`
 * are decimal STRINGS (see `transaction-fingerprint.ts`'s doc comment on why `Decimal`/`number`
 * are unsafe here) -- callers must pass the provider's/decrypted-DB's raw decimal string through
 * unchanged, never via `Number` or a freshly-constructed decimal.js `Decimal`.
 */
export interface SyncTransactionItem {
  providerTransactionId: string;
  amount: string;
  currency: string | null;
  transactionType: string | null;
  transactionCategory: string | null;
  description: string | null;
  merchantName: string | null;
  merchantCategory: string | null;
  transactionDate: string | null;
  settledDate: string | null;
  runningBalance: string | null;
  rawPayload: unknown;
}

export interface SyncTransactionsParams {
  em: EntityManager;
  connectionId: string;
  account: Account;
  transactions: SyncTransactionItem[];
  secretKey: string;
}

/**
 * Port of `_sync_transactions`. Dedup strategy:
 *
 *   Tier 1 (identity-scoped, primary when `account.identity_id` is set):
 *     lookup by `identityDedupHash`, falling back to `(account, providerTransactionId)` for rows
 *     stored before the account had an identity. A hit updates the existing row in place (never
 *     an ON CONFLICT UPDATE, to sidestep the 3-dialect ambiguity the Python comment calls out);
 *     a genuine miss upserts on `identityDedupHash`.
 *
 *   Legacy fallback (`account.identity_id` is null): lookup/upsert on `dedupHash`
 *     (`MD5(connectionId:providerTransactionId)`), unchanged pre-Phase-5 behavior.
 *
 * Two guards on the Tier 1 hit path, in order:
 *   1. `tier1_identity_mismatch_skipped` -- the row found by `identityDedupHash` belongs to a
 *      DIFFERENT account whose current `identity_id` no longer matches (a mid-flight
 *      unmerge/re-split race). Skipped entirely -- no insert count, no Event, no mutation.
 *   2. `tier1_collapse_stale_duplicate` -- the survivor's `dedupHash` doesn't match this
 *      connection's freshly computed legacy hash; if some OTHER row already holds that legacy
 *      hash (a stale pre-merge duplicate), it is deleted before the survivor is updated, avoiding
 *      a UNIQUE violation on `uq_transactions_dedup_hash`.
 *
 * Returns the count of genuinely new rows inserted (mirrors Python's `inserted` return value).
 */
export async function syncTransactions(params: SyncTransactionsParams): Promise<number> {
  const { em, connectionId, account, transactions, secretKey } = params;
  let inserted = 0;
  const identityId = account.identity?.id ?? null;

  for (const item of transactions) {
    const legacyHash = legacyDedupHash(connectionId, item.providerTransactionId);

    let tier1Hash: string | null = null;
    let contentHashVal: string | null = null;
    if (identityId) {
      tier1Hash = computeTier1Hash(identityId, item.providerTransactionId, secretKey);
      contentHashVal = computeContentHash(
        identityId,
        item.amount,
        item.transactionDate,
        item.description,
        secretKey,
      );
    }

    if (tier1Hash !== null) {
      let existingRow = await em.findOne(Transaction, { identityDedupHash: tier1Hash });
      if (existingRow === null) {
        // Secondary lookup: row stored before the account had an identity_id
        // (identityDedupHash is null on that row, so the first query never matches it).
        existingRow = await em.findOne(Transaction, {
          account: account.id,
          providerTransactionId: item.providerTransactionId,
        });
      }

      if (existingRow === null) {
        inserted += 1;
      }

      if (existingRow !== null) {
        if (existingRow.account?.id !== account.id) {
          const existingAccountId = existingRow.account?.id;
          const existingAccount = existingAccountId
            ? await em.findOne(Account, { id: existingAccountId })
            : null;
          const existingAccountIdentityId = existingAccount?.identity?.id ?? null;
          if (existingAccount === null || existingAccountIdentityId !== identityId) {
            // tier1_identity_mismatch_skipped -- hash collision or an in-flight identity
            // mis-merge; existingRow was not null, so `inserted` was already correctly left
            // un-incremented above. Skip the rest of this item entirely (including the
            // transaction_detected Event below), matching Python's `continue`.
            continue;
          }
        }

        // tier1_collapse_stale_duplicate: before writing this connection's legacy hash onto
        // the survivor, delete any OTHER row that already holds it (a true duplicate under the
        // now-unified identity) -- idempotent, a no-op if already collapsed by a prior re-sync.
        if (existingRow.dedupHash !== legacyHash) {
          const staleRow = await em.findOne(Transaction, {
            dedupHash: legacyHash,
            id: { $ne: existingRow.id },
          });
          if (staleRow !== null) {
            em.remove(staleRow);
            await em.flush();
          }
        }

        existingRow.identityDedupHash = tier1Hash;
        existingRow.dedupHash = legacyHash;
        existingRow.contentHash = contentHashVal;
        existingRow.status = "booked";
        existingRow.amount = item.amount;
        existingRow.currency = item.currency;
        existingRow.transactionType = item.transactionType;
        existingRow.transactionCategory = item.transactionCategory;
        existingRow.description = item.description;
        existingRow.merchantName = item.merchantName;
        existingRow.merchantCategory = item.merchantCategory;
        existingRow.transactionDate = item.transactionDate;
        existingRow.settledDate = item.settledDate;
        existingRow.runningBalance = item.runningBalance;
        existingRow.rawPayload = item.rawPayload;
        await em.flush();
      } else {
        await upsertEntity(
          em,
          Transaction,
          {
            account: account.id,
            card: null,
            providerTransactionId: item.providerTransactionId,
            status: "booked",
            amount: item.amount,
            currency: item.currency,
            transactionType: item.transactionType,
            transactionCategory: item.transactionCategory,
            description: item.description,
            merchantName: item.merchantName,
            merchantCategory: item.merchantCategory,
            transactionDate: item.transactionDate,
            settledDate: item.settledDate,
            runningBalance: item.runningBalance,
            dedupHash: legacyHash,
            identityDedupHash: tier1Hash,
            contentHash: contentHashVal,
            rawPayload: item.rawPayload,
          } as never,
          { conflictFields: ["identityDedupHash"] },
        );
      }
    } else {
      // Legacy fallback path (account.identity_id is null) -- behavior identical to
      // pre-Phase-5 sync so existing unmatched accounts are unaffected.
      const existing = await em.findOne(Transaction, { dedupHash: legacyHash });
      if (existing === null) {
        inserted += 1;
      }

      await upsertEntity(
        em,
        Transaction,
        {
          account: account.id,
          card: null,
          providerTransactionId: item.providerTransactionId,
          status: "booked",
          amount: item.amount,
          currency: item.currency,
          transactionType: item.transactionType,
          transactionCategory: item.transactionCategory,
          description: item.description,
          merchantName: item.merchantName,
          merchantCategory: item.merchantCategory,
          transactionDate: item.transactionDate,
          settledDate: item.settledDate,
          runningBalance: item.runningBalance,
          dedupHash: legacyHash,
          identityDedupHash: null,
          contentHash: null,
          rawPayload: item.rawPayload,
        } as never,
        { conflictFields: ["dedupHash"] },
      );
    }

    const event = em.create(Event, {
      eventType: "transaction_detected",
      sourceType: "observed",
      account,
      user: account.user,
      payload: {
        providerTransactionId: item.providerTransactionId,
        amount: item.amount,
      },
      occurredAt: new Date(),
      recordedAt: new Date(),
      explanation: item.description,
    });
    em.persist(event);
    await em.flush();
  }

  return inserted;
}

// ---------------------------------------------------------------------------
// Pending transactions -- `_sync_pending`'s delete-all-then-reinsert sweep.
// ---------------------------------------------------------------------------

export interface SyncPendingItem {
  providerTransactionId: string | null;
  amount: string | null;
  currency: string | null;
  description: string | null;
  merchantName: string | null;
  transactionDate: string | null;
  rawPayload: unknown;
}

/**
 * Port of `_sync_pending`'s DB-facing half (the `provider.supports_pending` gate and the
 * provider fetch itself are Phase F concerns -- callers here already have the `items` list).
 * Every sync wholesale replaces an account's pending transactions: bulk-delete all existing rows
 * for the account, then insert each fresh item -- there is no dedup/upsert for pending rows.
 */
export async function syncPendingTransactions(
  em: EntityManager,
  account: Account,
  items: SyncPendingItem[],
): Promise<void> {
  await em.nativeDelete(PendingTransaction, { account: account.id });
  for (const item of items) {
    const row = em.create(PendingTransaction, {
      account,
      providerTransactionId: item.providerTransactionId,
      amount: item.amount,
      currency: item.currency,
      description: item.description,
      merchantName: item.merchantName,
      transactionDate: item.transactionDate,
      rawPayload: item.rawPayload,
    });
    em.persist(row);
  }
  await em.flush();
}
