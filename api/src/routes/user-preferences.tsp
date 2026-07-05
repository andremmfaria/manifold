import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/user-preferences.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Phase I.2 (plan §9 item 2): self-service display preferences, one row per user. */
@tag("UserPreferences")
@route("/api/v1/users/me/preferences")
interface UserPreferencesResource {
  @get
  @operationId("getUserPreferences")
  getUserPreferences(): UserPreferences | AuthErrors;

  @patch
  @operationId("updateUserPreferences")
  updateUserPreferences(
    @body body: UserPreferencesUpdateRequest,
  ): UserPreferences | AuthErrors | UnprocessableEntityError;
}
