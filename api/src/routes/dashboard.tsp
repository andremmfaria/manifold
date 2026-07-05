import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/dashboard.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/dashboard.py, mounted at `/api/v1` (no resource
 * prefix). 403s for superadmin callers (financial data is per-user, not an admin surface). */
@tag("Dashboard")
@route("/api/v1")
interface Dashboard {
  @get
  @route("/dashboard/summary")
  @operationId("getDashboardSummary")
  getDashboardSummary(): DashboardSummary | AuthErrors;
}
