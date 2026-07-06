using Http;
using Rest;

namespace Manifold;

model UpdateAccountRequest {
  name?: string;
  hidden?: boolean;
}

@route("/accounts")
namespace Accounts {
  @get
  op list(): Account[];

  @get
  @route("/{id}")
  op get(@path id: string): Account | NotFoundError;

  @patch
  @route("/{id}")
  op update(@path id: string, @body body: UpdateAccountRequest): Account | NotFoundError;

  @get
  @route("/{id}/balances")
  op balances(@path id: string): BalanceSnapshot[] | NotFoundError;
}
