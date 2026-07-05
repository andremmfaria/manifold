/**
 * Maps this tier's error classes (`auth/errors.ts`: `AuthError`/`ForbiddenError`/
 * `OutOfScopeError`) onto the Phase D contract's error envelope (`{detail:{error, message?,
 * fields?}}`, FastAPI's wrapping shape -- see `api/src/models/common.tsp`). Any error exposing a
 * numeric `status` and string `code` is handled generically, so this also covers future error
 * classes without edits here, as long as they follow the same shape.
 */
import type { ErrorRequestHandler } from "express";

interface StatusCodedError {
  status: number;
  code: string;
  message?: string;
}

function isStatusCodedError(err: unknown): err is StatusCodedError {
  return (
    typeof err === "object" &&
    err !== null &&
    typeof (err as { status?: unknown }).status === "number" &&
    typeof (err as { code?: unknown }).code === "string"
  );
}

/**
 * Express error-handling middleware (4-arg signature, per Express convention) for this tier's
 * errors specifically. Mount it BEFORE any general-purpose fallback error handler (e.g.
 * `index.ts`'s express-openapi-validator error mapper), since it calls `next(err)` to pass through
 * anything it doesn't recognize.
 */
export const authErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (!isStatusCodedError(err)) {
    next(err);
    return;
  }
  res.status(err.status).json({
    detail: {
      error: err.code,
      ...(err.message && err.message !== err.code ? { message: err.message } : {}),
    },
  });
};
