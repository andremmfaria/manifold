/**
 * Pluggable KEK (Key Encryption Key) provider — system-design.md §8. Wraps
 * and unwraps per-user (and the singleton instance-level) DEKs. The DEK
 * itself is never stored unencrypted; only its wrapped ciphertext lives in
 * the database, and only a KeyProvider can turn it back into usable key
 * material.
 *
 * `wrapVersion` namespaces are per-backend so that dispatch from a stored
 * `wrap_version` to the backend that can unwrap it is never ambiguous:
 * `age-keyfile` owns the 1000-1999 range. `vault-transit` (v2) would own
 * a distinct range (e.g. 2000-2999) — not implemented in v0.
 */
export interface WrappedDek {
  ciphertext: Buffer;
  wrapVersion: number;
}

export interface KeyProvider {
  wrapDEK(dek: Buffer): Promise<WrappedDek>;
  unwrapDEK(ciphertext: Buffer, wrapVersion: number): Promise<Buffer>;
}
