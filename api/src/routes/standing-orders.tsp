import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/standing-orders.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/standing_orders.py, mounted at `/api/v1` (no
 * resource-level prefix — the router itself owns the full `/accounts/{id}/standing-orders`
 * path). */
@tag("StandingOrders")
@route("/api/v1")
interface StandingOrders {
  @get
  @route("/accounts/{account_id}/standing-orders")
  @operationId("getAccountStandingOrders")
  getAccountStandingOrders(
    @path account_id: string
  ): StandingOrder[] | AuthErrors | NotFoundError;

  /** EXTENSION beyond Python parity (plan §8 Phase D, R-a): Python only exposes a per-account
   * list; this adds a list-ALL-accessible-scope view across every account the caller can see,
   * alongside the existing per-account list, mirroring the direct-debits R-a extension. */
  @get
  @route("/standing-orders")
  @operationId("listStandingOrders")
  listStandingOrders(): StandingOrder[] | AuthErrors;
}
