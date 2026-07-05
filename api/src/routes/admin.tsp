import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/admin.tsp";
import "../models/users.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/admin.py, mounted at `/api/v1/admin`. Superadmin
 * only. Trigger paths are `/trigger`, NOT `/run` (the parity-inventory draft's shorthand). */
@tag("Admin")
@route("/api/v1/admin")
interface Admin {
  @get
  @route("/jobs")
  @operationId("listAdminJobs")
  listAdminJobs(): JobList | AuthErrors;

  @post
  @route("/jobs/detect-recurrence/trigger")
  @operationId("triggerDetectRecurrence")
  triggerDetectRecurrence(): {
    @statusCode statusCode: 202;
    @body body: StatusResponse;
  } | AuthErrors;

  @post
  @route("/jobs/evaluate-alarms/trigger")
  @operationId("triggerEvaluateAlarms")
  triggerEvaluateAlarms(): {
    @statusCode statusCode: 202;
    @body body: StatusResponse;
  } | AuthErrors;

  /** Phase I.9 (plan §9 item 9): closes the gap -- the other 2 of 4 cron jobs
   * (detect-recurrence/evaluate-alarms, above) already had a manual trigger; sync-all-connections
   * and run-data-retention-jobs did not. No Python equivalent existed for either. */
  @post
  @route("/jobs/sync-all-connections/trigger")
  @operationId("triggerSyncAllConnections")
  triggerSyncAllConnections(): {
    @statusCode statusCode: 202;
    @body body: StatusResponse;
  } | AuthErrors;

  @post
  @route("/jobs/run-data-retention/trigger")
  @operationId("triggerRunDataRetentionJobs")
  triggerRunDataRetentionJobs(): {
    @statusCode statusCode: 202;
    @body body: StatusResponse;
  } | AuthErrors;

  /** Phase I.12 (plan §9 item 12): email-invite flow, no Python equivalent. See
   * backend/src/entities/invites.ts's doc comment for the design. */
  @post
  @route("/users/invite")
  @operationId("inviteUser")
  inviteUser(@body body: UserInviteRequest): {
    @statusCode statusCode: 202;
    @body body: StatusResponse;
  } | AuthErrors | ConflictError | UnprocessableEntityError;
}
