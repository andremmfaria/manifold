import { randomUUID } from "node:crypto";
import type { Job } from "bullmq";
import type { AppDb } from "../../db/index.js";
import type { KeyProvider } from "../../crypto/key-provider.js";
import { unwrapDek } from "../../crypto/dek.js";
import { getUserById } from "../../repositories/users.repo.js";
import {
  getConnectionById,
  getConnectionOwnerId,
  updateConnectionAfterSync,
} from "../../repositories/connections.repo.js";
import { insertSyncRun } from "../../repositories/sync-runs.repo.js";
import { getProvider } from "../../providers/registry.js";
import type { SyncJobPayload } from "../connection.js";

export interface SyncJobDeps {
  db: AppDb;
  keyProvider: KeyProvider;
}

/**
 * `sync-connection` BullMQ processor (system-design.md §9 pipeline): fetch
 * /parse -> normalize -> derive Account/ProviderAccountLink/BalanceSnapshot/
 * Transaction rows -> write SyncRun -> update Connection.last_sync_at.
 * Runs exclusively as a BullMQ job — never invoked synchronously from a
 * request handler.
 */
export function makeSyncProcessor(deps: SyncJobDeps) {
  return async function processSyncJob(job: Job<SyncJobPayload>): Promise<void> {
    const { connectionId } = job.data;
    const startedAt = new Date().toISOString();

    const ownerId = await getConnectionOwnerId(deps.db, connectionId);
    if (!ownerId) throw new Error(`Connection ${connectionId} not found`);

    const owner = await getUserById(deps.db, ownerId);
    if (!owner) throw new Error(`Owning user for connection ${connectionId} not found`);

    const dek = await unwrapDek(deps.keyProvider, {
      dekCiphertext: owner.dek_ciphertext,
      dekWrapVersion: owner.dek_wrap_version,
    });

    const connection = await getConnectionById(deps.db, dek, connectionId);
    if (!connection) throw new Error(`Connection ${connectionId} not found`);

    try {
      const provider = getProvider(connection.provider);
      const outcome = await provider.sync(connectionId, { db: deps.db, dek });
      const finishedAt = new Date().toISOString();

      await insertSyncRun(deps.db, {
        id: randomUUID(),
        connection_id: connectionId,
        started_at: startedAt,
        finished_at: finishedAt,
        status: "ok",
        records_fetched: outcome.recordsFetched,
        error_message: null,
      });
      await updateConnectionAfterSync(deps.db, connectionId, {
        last_sync_at: finishedAt,
        status: "connected",
      });
    } catch (err) {
      const finishedAt = new Date().toISOString();
      const message = err instanceof Error ? err.message : String(err);

      await insertSyncRun(deps.db, {
        id: randomUUID(),
        connection_id: connectionId,
        started_at: startedAt,
        finished_at: finishedAt,
        status: "error",
        records_fetched: 0,
        error_message: message,
      });
      await updateConnectionAfterSync(deps.db, connectionId, {
        last_sync_at: finishedAt,
        status: "error",
      });
      throw err;
    }
  };
}
