import type { EntityManager } from "@mikro-orm/core";

import { SyncRun } from "../entities/sync.js";

/**
 * Port of `main.py`'s lifespan stale-`SyncRun` sweep:
 *   `UPDATE sync_runs SET status='failed', error_code='interrupted', completed_at=now()
 *    WHERE status='running' AND started_at < now() - 2h`
 * Committed once at boot, BEFORE the server starts accepting traffic (this function's caller,
 * `startup/index.ts`, enforces that ordering -- this function itself has no opinion on when it's
 * called). `status`/`started_at`/`completed_at`/`error_code` are all plaintext `SyncRun` columns
 * (schema-truth.md), so this is a plain bulk `nativeUpdate`, no DEK context needed.
 */
const STALE_SYNC_RUN_THRESHOLD_MS = 2 * 60 * 60 * 1000;

export async function sweepStaleSyncRuns(
  em: EntityManager,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - STALE_SYNC_RUN_THRESHOLD_MS);
  return em.nativeUpdate(
    SyncRun,
    { status: "running", startedAt: { $lt: cutoff } } as never,
    { status: "failed", errorCode: "interrupted", completedAt: now } as never,
  );
}
