import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/notification-deliveries.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/notification_deliveries.py, mounted at
 * `/api/v1/notification-deliveries`. This is the CURRENT (reachable) notification-deliveries
 * surface — see the coverage report for the separate `delivery_router` alias defined in
 * notifiers.py, which is dead code (never mounted in main.py) and is NOT part of this contract.
 * 403s for superadmin callers. */
@tag("NotificationDeliveries")
@route("/api/v1/notification-deliveries")
interface NotificationDeliveries {
  @get
  @operationId("listNotificationDeliveries")
  listNotificationDeliveries(
    @query alarm_id?: string,
    @query notifier_id?: string,
    @query @minValue(1) page?: int32 = 1,
    @query @minValue(1) @maxValue(100) page_size?: int32 = 50
  ): NotificationDeliveryList | AuthErrors | UnprocessableEntityError;

  @get
  @route("/{delivery_id}")
  @operationId("getNotificationDelivery")
  getNotificationDelivery(
    @path delivery_id: string
  ): NotificationDelivery | AuthErrors | NotFoundError;
}
