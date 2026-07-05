import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/instance-settings.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Phase I.7 (plan §9 item 7): instance-wide settings, superadmin only. */
@tag("InstanceSettings")
@route("/api/v1/admin/instance")
interface InstanceSettingsResource {
  @get
  @operationId("getInstanceSettings")
  getInstanceSettings(): InstanceSettings | AuthErrors;

  @patch
  @operationId("updateInstanceSettings")
  updateInstanceSettings(
    @body body: InstanceSettingsUpdateRequest,
  ): InstanceSettings | AuthErrors | UnprocessableEntityError;
}
