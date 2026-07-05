import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/direct-debits.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/direct_debits.py, mounted at `/api/v1` (no
 * resource-level prefix — the router itself owns the full `/accounts/{id}/direct-debits`
 * path). */
@tag("DirectDebits")
@route("/api/v1")
interface DirectDebits {
  @get
  @route("/accounts/{account_id}/direct-debits")
  @operationId("getAccountDirectDebits")
  getAccountDirectDebits(
    @path account_id: string
  ): DirectDebit[] | AuthErrors | NotFoundError;

  /** EXTENSION beyond Python parity (plan §8 Phase D, R-a): Python only exposes a per-account
   * list; this adds a list-ALL-accessible-scope view across every account the caller can see
   * (owner + `account_access` grants), for the cross-account direct-debits screen. The handler
   * fans out per-owner across the accessible scope (reusing the same access-scope helper as
   * every other scoped list endpoint) — never one un-scoped query. */
  @get
  @route("/direct-debits")
  @operationId("listDirectDebits")
  listDirectDebits(): DirectDebit[] | AuthErrors;
}
