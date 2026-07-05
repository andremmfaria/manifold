/**
 * Sync-trigger inline fallback (plan §8 Phase F2 task 4, C-3): "when the Redis broker is
 * unreachable, the manual-sync handler falls back to running the sync inline (matching Python's
 * broker-down-non-fatal behavior) while still returning 202 semantics to the caller."
 *
 * This is a thin, discoverability-only re-export of `sync-orchestration.ts`'s `syncConnectionById`
 * under the name the handler layer should reach for specifically for this purpose -- the function
 * itself is identical to what the `sync_connection` BullMQ job processor calls
 * (`processors.ts::syncConnection`), so "run inline" and "run via the queue" are guaranteed to
 * behave identically, not two parallel implementations that can drift.
 *
 * Expected handler-layer usage (Phase F1, not built here):
 *
 *   try {
 *     await jobsClient.enqueueSyncConnection({ connectionId, syncRunId: run.id });
 *   } catch {
 *     // Broker unreachable -- run inline instead, but still respond 202 (fire-and-forget from
 *     // the caller's perspective either way; Python's own behavior is non-fatal here too).
 *     void runSyncConnectionInline(em, connectionId, secretKey, run.id);
 *   }
 *   res.status(202).json({ sync_run_id: run.id });
 */
export { syncConnectionById as runSyncConnectionInline } from "./sync-orchestration.js";
