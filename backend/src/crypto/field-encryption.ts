import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Field-level AES-256-GCM encryption (system-design.md §8) — used by the
 * repository layer only, never directly by route handlers. A random IV is
 * generated per call; IV + authTag + ciphertext are packed into one buffer,
 * then base64-encoded for storage in a TEXT column (§4's cross-dialect
 * storage rule — no native BLOB/JSON column type on any dialect).
 */
const ALGORITHM = "aes-256-gcm";
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const KEY_LENGTH_BYTES = 32;

function assertKeyLength(dek: Buffer): void {
  if (dek.length !== KEY_LENGTH_BYTES) {
    throw new Error(`field-encryption requires a ${KEY_LENGTH_BYTES}-byte DEK, got ${dek.length}`);
  }
}

/** Encrypts a UTF-8 string field, returning a base64-packed ciphertext for storage. */
export function encryptField(dek: Buffer, plaintext: string): string {
  assertKeyLength(dek);
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(ALGORITHM, dek, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, ciphertext]).toString("base64");
}

/** Decrypts a value produced by {@link encryptField} back to its original UTF-8 string. */
export function decryptField(dek: Buffer, packed: string): string {
  assertKeyLength(dek);
  const buf = Buffer.from(packed, "base64");
  if (buf.length < IV_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES) {
    throw new Error("field-encryption: packed value too short to contain IV + authTag");
  }
  const iv = buf.subarray(0, IV_LENGTH_BYTES);
  const authTag = buf.subarray(IV_LENGTH_BYTES, IV_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES);
  const ciphertext = buf.subarray(IV_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES);
  const decipher = createDecipheriv(ALGORITHM, dek, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
