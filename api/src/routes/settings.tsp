import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/settings.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/settings.py, mounted at `/api/v1` (no resource
 * prefix). Any authenticated user may read these instance-level cron/timing settings — no
 * superadmin gate, unlike email-settings/session-settings. */
@tag("Settings")
@route("/api/v1")
interface SettingsResource {
  @get
  @route("/settings")
  @operationId("getSettings")
  getSettings(): Settings | AuthErrors;
}
