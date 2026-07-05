import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/sync.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/sync.py, mounted at `/api/v1` (no resource prefix).
 * Cross-connection sync-run listing, scoped to the caller's accessible connections. Not
 * paginated (matches Python). */
@tag("Sync")
@route("/api/v1")
interface Sync {
  @get
  @route("/sync-runs")
  @operationId("listSyncRuns")
  listSyncRuns(): SyncRun[] | AuthErrors;

  @get
  @route("/sync-runs/{sync_run_id}")
  @operationId("getSyncRun")
  getSyncRun(@path sync_run_id: string): SyncRun | AuthErrors | NotFoundError;
}
