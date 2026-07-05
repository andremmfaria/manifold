import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/transactions.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/transactions.py, mounted at `/api/v1/transactions`.
 * Deliberately NOT paginated (matches Python) — the handler runs one query per owner DEK across
 * the caller's accessible scope, merges, and sorts globally by `created_at desc`. */
@tag("Transactions")
@route("/api/v1/transactions")
interface Transactions {
  /** EXTENSION beyond Python parity (plan §8 Phase D, R-b): adds `from`/`to`/`currency`/
   * `status`/`search` server-side filters. Python today only supports `account_id`+`status`.
   * Chosen over client-side filtering because the FE currently filters client-side over this
   * same unpaginated, 200-row-capped result set — beyond the cap that silently drops matches,
   * a correctness bug, not just a UX shortcut. `search` matches description OR merchant_name. */
  @get
  @operationId("listTransactions")
  listTransactions(
    @query account_id?: string,
    @query status?: string,
    @query("from") from_date?: string,
    @query("to") to_date?: string,
    @query currency?: string,
    @query search?: string
  ): Transaction[] | AuthErrors | UnprocessableEntityError;
}
