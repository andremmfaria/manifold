using Http;

namespace Manifold;

/** Generic problem response for 4xx/5xx — every error route returns this shape. */
model ErrorResponse {
  error: string;
  message: string;
  fields?: Record<string>;
}

@error
model NotFoundError is ErrorResponse;

@error
model ConflictError is ErrorResponse;

@error
model ValidationError is ErrorResponse;

@error
model UnauthorizedError is ErrorResponse;

@error
model ForbiddenError is ErrorResponse;

enum ProviderId {
  json_import,
  truelayer,
}

enum ConnectionStatus {
  connected,
  reauth_required,
  error,
  disconnected,
}

enum AccountType {
  current,
  savings,
  credit,
}

enum TransactionStatus {
  PENDING,
  SETTLED,
}

enum SyncRunStatus {
  ok,
  error,
}

/** ISO-4217 3-letter currency code. */
scalar CurrencyCode extends string;
