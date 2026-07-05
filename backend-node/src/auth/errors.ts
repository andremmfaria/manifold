/**
 * Node port of the HTTP-status-bearing exceptions `api/deps.py` raises directly (via
 * `HTTPException`) rather than routing through `manifold.exceptions`' `NotFoundError`/
 * `AuthorizationError` (those two already have Phase D-era handlers; deps.py's own 401/403s are
 * ad hoc `HTTPException` calls with no dedicated class). This module gives the Node port the same
 * three shapes as first-class error classes so middleware/scope code can `throw` them and a single
 * error-mapping layer (`middleware/error-handler.ts`) can turn them into the contract's
 * `{detail:{error, message?}}` envelope, instead of every call site hand-rolling `res.status(...)`.
 */

/** Matches `deps.py::_auth_error` -- HTTP 401, `{"error": code}}`. Default code is `"unauthorized"`. */
export class AuthError extends Error {
  readonly status = 401;
  readonly code: string;

  constructor(code: string = "unauthorized") {
    super(code);
    this.name = "AuthError";
    this.code = code;
  }
}

/** Matches `deps.py::get_current_user`'s `403 password_change_required` and
 *  `require_superadmin`'s `403 forbidden` -- both are ad hoc `HTTPException(403, ...)` in Python. */
export class ForbiddenError extends Error {
  readonly status = 403;
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "ForbiddenError";
    this.code = code;
  }
}

/** Matches the accounts.py/etc. 404-not-403 pattern for out-of-scope resources (never a bare 403,
 *  so as not to confirm existence to an unauthorized caller) -- see `auth/scope.ts`. */
export class OutOfScopeError extends Error {
  readonly status = 404;
  readonly code = "not_found";

  constructor() {
    super("not_found");
    this.name = "OutOfScopeError";
  }
}
