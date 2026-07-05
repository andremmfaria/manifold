/**
 * Node port of the provider/sync error hierarchy in `manifold.exceptions` (Python) --
 * `ProviderError`/`ProviderAuthError`/`ProviderRateLimitError` and `SyncError`, the four classes
 * `providers/exceptions.py` re-exports and `domain/sync_engine.py` catches by type to decide the
 * connection's post-failure `status`/`auth_status`. Only the fields the Node port's callers
 * actually branch on are ported (`errorCode`, `detail`) -- no attempt to mirror Python's full
 * exception taxonomy (`ProviderUnavailableError`/`ProviderDataError`/etc. are unused by any code
 * path this phase ports).
 */

export class ProviderError extends Error {
  readonly errorCode: string;
  readonly detail: Record<string, unknown>;

  constructor(
    message = "provider error",
    options: { errorCode?: string; detail?: Record<string, unknown> } = {},
  ) {
    super(message);
    this.name = "ProviderError";
    this.errorCode = options.errorCode ?? "provider_error";
    this.detail = options.detail ?? { message };
  }
}

export class ProviderAuthError extends ProviderError {
  constructor(message = "provider auth failed", detail?: Record<string, unknown>) {
    super(message, { errorCode: "provider_auth", detail });
    this.name = "ProviderAuthError";
  }
}

export class ProviderRateLimitError extends ProviderError {
  readonly retryAfter: number;

  constructor(
    options: { retryAfter?: number; message?: string; detail?: Record<string, unknown> } = {},
  ) {
    const retryAfter = options.retryAfter ?? 60;
    const message = options.message ?? `Rate limited; retry after ${retryAfter}s`;
    const detail = options.detail ?? { message, retry_after: retryAfter };
    super(message, { errorCode: "rate_limited", detail });
    this.name = "ProviderRateLimitError";
    this.retryAfter = retryAfter;
  }
}

export class SyncError extends Error {
  readonly errorCode: string;
  readonly detail: Record<string, unknown>;

  constructor(
    message = "sync failed",
    options: { errorCode?: string; detail?: Record<string, unknown> } = {},
  ) {
    super(message);
    this.name = "SyncError";
    this.errorCode = options.errorCode ?? "sync_error";
    this.detail = options.detail ?? { message };
  }
}
