import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/session-settings.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/session_settings.py, mounted at
 * `/api/v1/session-settings`. Superadmin only. */
@tag("SessionSettings")
@route("/api/v1/session-settings")
interface SessionSettingsResource {
  @get
  @operationId("getSessionSettings")
  getSessionSettings(): SessionSettings | AuthErrors;

  @put
  @operationId("updateSessionSettings")
  updateSessionSettings(
    @body body: SessionSettingsUpdateRequest
  ): SessionSettings | AuthErrors | UnprocessableEntityError;
}
