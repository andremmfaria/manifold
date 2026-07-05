import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/admin.tsp";
import "../models/users.tsp";
import "../models/audit-log.tsp";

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

  /** Phase I.6 (plan §9 item 6): filterable audit log. Deliberately NOT paginated (same
   * `limit`-capped, no-cursor convention as `listTransactions`) -- `limit` defaults/caps in the
   * handler, not here (mirrors `listTransactions`'s own comment on why: this port has no
   * shared cursor-pagination primitive yet). */
  @get
  @route("/audit-log")
  @operationId("listAuditLog")
  listAuditLog(
    @query actor_user_id?: string,
    @query action?: string,
    @query target_type?: string,
    @query("from") from_date?: string,
    @query("to") to_date?: string,
    @query limit?: int32
  ): AuditLogEntry[] | AuthErrors;

  /** Phase I.4 (`.plans/redesign/passkeys-2fa-design.md` §3): deletes all 5 2FA row types
   * (TOTP, WebAuthn credentials, recovery codes, in-flight challenges, throttle) for the target
   * user -- DEK-free deletes, the superadmin never reads the TOTP secret or any credential.
   * Idempotent (a user with no 2FA enrolled at all returns 204, not 404). Audit-logged (Phase
   * I.6's `recordAuditEvent`) -- resetting someone else's 2nd factor is exactly the kind of
   * security-sensitive admin action that log exists for. */
  @delete
  @route("/users/{user_id}/2fa")
  @operationId("adminResetTwoFactor")
  adminResetTwoFactor(@path user_id: string): {
    @statusCode statusCode: 204;
  } | AuthErrors;
}
