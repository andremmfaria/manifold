import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/notification-preferences.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Phase I.3 (plan §9 item 3): self-service personal notification preferences, one row per user. */
@tag("NotificationPreferences")
@route("/api/v1/users/me/notification-preferences")
interface NotificationPreferencesResource {
  @get
  @operationId("getNotificationPreferences")
  getNotificationPreferences(): NotificationPreferences | AuthErrors;

  @patch
  @operationId("updateNotificationPreferences")
  updateNotificationPreferences(
    @body body: NotificationPreferencesUpdateRequest,
  ): NotificationPreferences | AuthErrors | UnprocessableEntityError;
}
