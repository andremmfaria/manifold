import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Node port of Python's `_current_dek: ContextVar[bytes | None]` (encryption.py) +
 * `with_user_dek`/`with_master_dek` (api/_crypto.py). `AsyncLocalStorage` is the Node
 * equivalent of a ContextVar for per-async-call-chain state: a store set inside `run()` is
 * visible to everything awaited/called within that callback, and callers on a different chain
 * (or before any `run()` call) don't see it — same fail-closed shape as Python's ContextVar
 * default of `None` + `_require_dek()` raising.
 */

const storage = new AsyncLocalStorage<Buffer>();

/** Matches Python's `RuntimeError("No encryption context set")`. */
export class NoEncryptionContextError extends Error {
  constructor() {
    super("No encryption context set");
    this.name = "NoEncryptionContextError";
  }
}

/** Throws (fail-closed) if no DEK context is active — never returns undefined/garbage. */
export function requireDek(): Buffer {
  const dek = storage.getStore();
  if (dek === undefined) {
    throw new NoEncryptionContextError();
  }
  return dek;
}

export function hasDekContext(): boolean {
  return storage.getStore() !== undefined;
}

/**
 * Runs `fn` with `dek` as the active encryption context for the duration of the call
 * (including anything awaited inside it). Equivalent to Python's
 * `EncryptionService.user_dek_context` / `with_user_dek` / `with_master_dek`.
 */
export function withDekContext<T>(dek: Buffer, fn: () => T): T {
  return storage.run(dek, fn);
}
