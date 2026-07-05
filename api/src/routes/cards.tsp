import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/cards.tsp";
import "../models/accounts.tsp";
import "../models/transactions.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/cards.py, mounted at `/api/v1/cards`. */
@tag("Cards")
@route("/api/v1/cards")
interface Cards {
  @get
  @operationId("listCards")
  listCards(): Card[] | AuthErrors;

  @get
  @route("/{card_id}")
  @operationId("getCard")
  getCard(@path card_id: string): Card | AuthErrors | NotFoundError;

  @get
  @route("/{card_id}/balances")
  @operationId("getCardBalances")
  getCardBalances(@path card_id: string): Balance[] | AuthErrors | NotFoundError;

  @get
  @route("/{card_id}/transactions")
  @operationId("getCardTransactions")
  getCardTransactions(@path card_id: string): Transaction[] | AuthErrors | NotFoundError;
}
