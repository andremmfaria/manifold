import { randomBytes } from "node:crypto";
import type { KeyProvider } from "./key-provider.js";

export const DEK_LENGTH_BYTES = 32;

export interface WrappedDekRecord {
  /** Base64-encoded wrapped-DEK ciphertext — stored in `*_ciphertext` columns as TEXT. */
  dekCiphertext: string;
  dekWrapVersion: number;
}

/**
 * Generates a fresh per-user DEK and wraps it via the active KeyProvider —
 * called at user-creation time (bootstrap and invite-accept, system-design.md
 * §8) and once for the singleton InstanceSettings row at bootstrap.
 */
export async function createWrappedDek(keyProvider: KeyProvider): Promise<WrappedDekRecord> {
  const dek = randomBytes(DEK_LENGTH_BYTES);
  const { ciphertext, wrapVersion } = await keyProvider.wrapDEK(dek);
  return { dekCiphertext: ciphertext.toString("base64"), dekWrapVersion: wrapVersion };
}

/** Unwraps a stored DEK record back into raw key bytes for use by field-encryption. */
export async function unwrapDek(
  keyProvider: KeyProvider,
  record: WrappedDekRecord,
): Promise<Buffer> {
  const ciphertext = Buffer.from(record.dekCiphertext, "base64");
  return keyProvider.unwrapDEK(ciphertext, record.dekWrapVersion);
}
