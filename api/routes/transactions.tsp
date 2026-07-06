using Http;
using Rest;

namespace Manifold;

@route("/transactions")
namespace Transactions {
  @get
  op list(
    @query account_id?: string,
    @query currency?: CurrencyCode,
    @query status?: TransactionStatus,
    @query date_from?: utcDateTime,
    @query date_to?: utcDateTime,
    @query q?: string,
  ): Transaction[];

  @get
  @route("/{id}")
  op get(@path id: string): TransactionDetail | NotFoundError;
}
