import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: main.py registers `@app.get("/health")` directly on the FastAPI app with
 * NO `/api/v1` prefix (all other routers are mounted under it) — this is the one unprefixed
 * route in the whole surface. */
@tag("Health")
@route("/health")
interface Health {
  @get
  @operationId("health")
  health(): HealthResponse;
}
