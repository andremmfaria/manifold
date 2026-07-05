import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

/**
 * Ground truth for error shapes (verified against backend/src/manifold/api/*.py + main.py
 * exception handlers):
 *  - Most `HTTPException(status_code=N, detail={"error": "...", ...})` calls produce a JSON
 *    body of `{"detail": {"error": "...", "message"?: "...", "fields"?: [...]}}` — FastAPI
 *    always wraps whatever `detail` value is passed under a top-level `"detail"` key.
 *  - A few routes pass a bare string detail (e.g. accounts.py's
 *    `HTTPException(403, detail="financial_data_forbidden")`), and the app-level domain
 *    exception handlers in main.py (NotFoundError/AuthorizationError/ConflictError/
 *    ValidationError) also render `{"detail": str(exc)}` — a plain string, not an object.
 *  - FastAPI's own automatic request-validation failures (malformed body/query/path against
 *    the pydantic model) render `{"detail": [{"loc": [...], "msg": "...", "type": "..."}]}`.
 * `ErrorDetail` below models the object-or-string duality; `UnprocessableEntityError` additionally
 * covers the auto-validation array shape.
 */
model ErrorBody {
  error: string;
  message?: string;
  fields?: string[];
}

alias ErrorDetail = ErrorBody | string;

@error
model BadRequestError {
  @statusCode statusCode: 400;
  detail: ErrorDetail;
}

@error
model UnauthorizedError {
  @statusCode statusCode: 401;
  detail: ErrorDetail;
}

@error
model ForbiddenError {
  @statusCode statusCode: 403;
  detail: ErrorDetail;
}

@error
model NotFoundError {
  @statusCode statusCode: 404;
  detail: ErrorDetail;
}

@error
model ConflictError {
  @statusCode statusCode: 409;
  detail: ErrorDetail;
}

/** One item of FastAPI's automatic pydantic request-validation error array. */
model ValidationIssue {
  loc: (string | int32)[];
  msg: string;
  type: string;
}

@error
model UnprocessableEntityError {
  @statusCode statusCode: 422;
  detail: ErrorDetail | ValidationIssue[];
}

/** Phase I.4 (`.plans/redesign/passkeys-2fa-design.md` §3): the shared MFA-failure throttle's
 * lockout response -- 5 consecutive TOTP/recovery-code/WebAuthn failures locks the account's
 * 2nd-factor verification for 15 minutes. */
@error
model TooManyRequestsError {
  @statusCode statusCode: 429;
  detail: ErrorDetail;
}

/** Phase I.4 (`.plans/redesign/passkeys-2fa-design.md` §6): returned by every WebAuthn/passkey
 * endpoint when `WEBAUTHN_RP_ID`/`WEBAUTHN_RP_ORIGINS` are unset -- fail-closed, not a derived
 * default (deriving the RP id from the request's `Host` header would let a request choose its
 * own WebAuthn trust anchor). TOTP/recovery-code endpoints are unaffected -- they work with zero
 * configuration. */
@error
model ServiceUnavailableError {
  @statusCode statusCode: 503;
  detail: ErrorDetail;
}

/** Reusable error union for any endpoint gated by `get_current_user` (401 no/invalid token,
 * 403 `must_change_password` gate) or `require_superadmin` (401 + 403 wrong role) — both
 * dependencies in the Python app produce the same two status codes. */
alias AuthErrors = UnauthorizedError | ForbiddenError;

model StatusResponse {
  status: string;
}

model DeletedResponse {
  deleted: boolean;
}

model HealthResponse {
  status: string;
  version: string;
}
