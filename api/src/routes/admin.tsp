import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/admin.tsp";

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
}
