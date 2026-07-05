import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/accounts.tsp";
import "../models/transactions.tsp";
import "../models/recurrence-profiles.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/accounts.py, mounted at `/api/v1/accounts`. */
@tag("Accounts")
@route("/api/v1/accounts")
interface Accounts {
  @get
  @operationId("listAccounts")
  listAccounts(
    @query @minValue(1) page?: int32 = 1,
    @query @minValue(1) @maxValue(100) page_size?: int32 = 50
  ): AccountList | AuthErrors | UnprocessableEntityError;

  /** Phase I.11 (plan §9 item 11): cross-account balance-history aggregate. Declared here BEFORE
   * `getAccount` -- the Node handler registration must match (Express matches route patterns in
   * registration order; see backend/src/handlers/accounts.ts's getBalanceHistory doc comment). */
  @get
  @route("/balance-history")
  @operationId("getBalanceHistory")
  getBalanceHistory(
    @query("from") from_ts?: string,
    @query("to") to_ts?: string
  ): BalanceHistoryPoint[] | AuthErrors;

  @get
  @route("/{account_id}")
  @operationId("getAccount")
  getAccount(@path account_id: string): Account | AuthErrors | NotFoundError;

  @get
  @route("/{account_id}/balances")
  @operationId("getAccountBalances")
  getAccountBalances(
    @path account_id: string,
    @query("from") from_ts?: string,
    @query("to") to_ts?: string
  ): Balance[] | AuthErrors | NotFoundError;

  @get
  @route("/{account_id}/transactions")
  @operationId("getAccountTransactions")
  getAccountTransactions(
    @path account_id: string
  ): Transaction[] | AuthErrors | NotFoundError;

  /** NOTE: `page_size` caps at 200 here (accounts.py), NOT the 100 cap used by every other
   * paginated list in this API (verified against source — this one endpoint really is
   * different) — also 403s for superadmin callers (`financial_data_forbidden`), unlike most
   * other endpoints where superadmin is simply not a member of any account's scope. */
  @get
  @route("/{account_id}/recurrence-profiles")
  @operationId("getAccountRecurrenceProfiles")
  getAccountRecurrenceProfiles(
    @path account_id: string,
    @query @minValue(1) page?: int32 = 1,
    @query @minValue(1) @maxValue(200) page_size?: int32 = 50
  ): RecurrenceProfileList | AuthErrors | NotFoundError | UnprocessableEntityError;

  @get
  @route("/{account_id}/pending")
  @operationId("getAccountPendingTransactions")
  getAccountPendingTransactions(
    @path account_id: string
  ): PendingTransaction[] | AuthErrors | NotFoundError;
}
