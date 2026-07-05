import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/notifiers.tsp";
import "../models/notification-deliveries.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/notifiers.py, mounted at `/api/v1/notifiers`.
 * 403s for superadmin callers. Mutating operations additionally require the caller to be the
 * notifier's OWNER (not just in scope via an access grant) — a scoped-but-non-owner caller
 * gets 403, a fully out-of-scope caller gets 404 (existence hidden). */
@tag("Notifiers")
@route("/api/v1/notifiers")
interface Notifiers {
  @get
  @operationId("listNotifiers")
  listNotifiers(
    @query @minValue(1) page?: int32 = 1,
    @query @minValue(1) @maxValue(100) page_size?: int32 = 50
  ): NotifierList | AuthErrors | UnprocessableEntityError;

  @post
  @operationId("createNotifier")
  createNotifier(@body body: NotifierCreateRequest): {
    @statusCode statusCode: 201;
    @body body: Notifier;
  } | AuthErrors | UnprocessableEntityError;

  @get
  @route("/{notifier_id}")
  @operationId("getNotifier")
  getNotifier(@path notifier_id: string): Notifier | AuthErrors | NotFoundError;

  @patch
  @route("/{notifier_id}")
  @operationId("updateNotifier")
  updateNotifier(
    @path notifier_id: string,
    @body body: NotifierUpdateRequest
  ): Notifier | AuthErrors | NotFoundError | UnprocessableEntityError;

  /** NOTE: the Python route sets no explicit status_code and returns `DeletedResponse` —
   * this is a 200 with a `{deleted: true}` body, NOT a 204/empty response like most other
   * `delete*` operations in this API. Also 409s if the notifier is still assigned to an
   * active alarm. */
  @delete
  @route("/{notifier_id}")
  @operationId("deleteNotifier")
  deleteNotifier(
    @path notifier_id: string
  ): DeletedResponse | AuthErrors | NotFoundError | ConflictError;

  @post
  @route("/{notifier_id}/test")
  @operationId("testNotifier")
  testNotifier(@path notifier_id: string): NotifierTestResponse | AuthErrors | NotFoundError;

  @get
  @route("/{notifier_id}/deliveries")
  @operationId("listNotifierDeliveries")
  listNotifierDeliveries(
    @path notifier_id: string,
    @query @minValue(1) page?: int32 = 1,
    @query @minValue(1) @maxValue(100) page_size?: int32 = 50
  ): NotificationDeliveryList | AuthErrors | NotFoundError | UnprocessableEntityError;
}
