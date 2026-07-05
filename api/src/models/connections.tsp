import "@typespec/http";
import "./sync.tsp";

using TypeSpec.Http;

namespace Manifold;

model Connection {
  id: string;
  user_id: string;
  provider_type: string;
  display_name?: string;
  status: string;
  auth_status: string;
  config: Record<unknown>;
  consent_expires_at?: utcDateTime;
  last_sync_at?: utcDateTime;
  created_at: utcDateTime;
  updated_at: utcDateTime;
}

model ConnectionCreateRequest {
  provider_type: string;
  display_name?: string;
  credentials?: Record<unknown>;
  config?: Record<unknown>;
}

model ConnectionUpdateRequest {
  display_name?: string;
  status?: string;
  auth_status?: string;
  credentials?: Record<unknown>;
  config?: Record<unknown>;
}

model OAuthStartRequest {
  provider_type: string;
  display_name?: string;
}

model ConnectionAuthUrlResponse {
  auth_url: string;
}

model ConnectionSyncResponse {
  sync_run_id: string;
  status: string;
}

/** CONTRACT DECISION (plan §8 Phase D, FE↔BE audit slice-2 finding 9): today's Python endpoint
 * returns a bare `SyncRunResponse[]`, but two FE components assume incompatible shapes on the
 * same endpoint. This contract picks ONE shape — an `items` envelope WITHOUT the
 * total/page/page_size pagination fields (Python does not paginate this endpoint; adding a
 * `limit` query param is enough per the audit). */
model ConnectionSyncRunsResponse {
  items: SyncRun[];
}
