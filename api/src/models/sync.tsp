import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

/** Ground truth: models/sync_run.py + sync_engine.py — SyncRun lifecycle is exactly
 * queued -> running -> (success | failed), no other values. */
enum SyncRunStatus {
  queued,
  running,
  success,
  failed,
}

model SyncRun {
  id: string;
  provider_connection_id?: string;
  account_id?: string;
  status: SyncRunStatus;
  started_at?: utcDateTime;
  completed_at?: utcDateTime;
  accounts_synced?: int32;
  transactions_synced?: int32;
  new_transactions?: int32;
  error_code?: string;
  /** Plain (non-encrypted) JSON — models/sync_run.py stores `error_detail` unencrypted,
   * unlike most other free-form JSON columns in this schema. */
  error_detail?: Record<unknown>;
  created_at: utcDateTime;
}
