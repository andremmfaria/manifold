import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Node port of `manifold.security.encryption.EncryptionService` (Python).
 * Parity confirmed in Phase B (backend/test/crypto-parity/*): HKDF-SHA256 with
 * `salt=Buffer.alloc(32)` (Node's equivalent of Python's `HKDF(salt=None)`), AES-256-GCM
 * with layout `nonce(12) || ciphertext || tag(16)` and no AAD.
 *
 * This module is intentionally free of any DEK-context/ContextVar equivalent — that lives in
 * `dek-context.ts` (AsyncLocalStorage) so the two concerns (raw crypto primitives vs. "what DEK
 * is active for the current owner") stay independently testable, matching the Python module
 * split between `encryption.py` (primitives) and its own `_current_dek` ContextVar.
 */

const HKDF_LENGTH = 32;
const HKDF_SALT = Buffer.alloc(32);
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;

export const HKDF_INFO = {
  jwtSigning: "manifold-jwt-signing",
  dekMaster: "manifold-dek-master",
  fingerprint: "manifold-fingerprint",
  txnDedup: "manifold-txn-dedup",
  txnContent: "manifold-txn-content",
  /** Phase I.4 (`.plans/redesign/passkeys-2fa-design.md` §3): a SEPARATE HKDF label from
   *  `jwtSigning`, deriving a different key -- this is what makes a partial-auth `mfa_token`
   *  structurally unable to pass `verifyAccessToken`'s signature check (and vice versa), a
   *  stronger guarantee than a shared key + different claim shape would give. */
  mfaToken: "manifold-mfa-token",
} as const;

/** Byte-identical to Python's `HKDF(algorithm=SHA256(), length=32, salt=None, info=info).derive(secret_key)`. */
export function deriveKey(secretKey: string, info: string): Buffer {
  const ikm = Buffer.from(secretKey, "utf8");
  return Buffer.from(hkdfSync("sha256", ikm, HKDF_SALT, Buffer.from(info, "utf8"), HKDF_LENGTH));
}

export function dekMasterKey(secretKey: string): Buffer {
  return deriveKey(secretKey, HKDF_INFO.dekMaster);
}

export function jwtSigningKey(secretKey: string): Buffer {
  return deriveKey(secretKey, HKDF_INFO.jwtSigning);
}

export function fingerprintKey(secretKey: string): Buffer {
  return deriveKey(secretKey, HKDF_INFO.fingerprint);
}

export function txnDedupKey(secretKey: string): Buffer {
  return deriveKey(secretKey, HKDF_INFO.txnDedup);
}

export function txnContentKey(secretKey: string): Buffer {
  return deriveKey(secretKey, HKDF_INFO.txnContent);
}

export function mfaTokenSigningKey(secretKey: string): Buffer {
  return deriveKey(secretKey, HKDF_INFO.mfaToken);
}

/** `nonce(12) || ciphertext || tag(16)`, matching Python's `encrypt_bytes`. */
export function encryptBytes(value: Buffer, key: Buffer): Buffer {
  const nonce = randomNonce();
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([cipher.update(value), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([nonce, ciphertext, tag]);
}

export function decryptBytes(value: Buffer, key: Buffer): Buffer {
  const nonce = value.subarray(0, NONCE_LENGTH);
  const ciphertext = value.subarray(NONCE_LENGTH, value.length - TAG_LENGTH);
  const tag = value.subarray(value.length - TAG_LENGTH);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function encryptText(value: string, key: Buffer): Buffer {
  return encryptBytes(Buffer.from(value, "utf8"), key);
}

export function decryptText(value: Buffer, key: Buffer): string {
  return decryptBytes(value, key).toString("utf8");
}

function randomNonce(): Buffer {
  // node:crypto randomBytes is CSPRNG-backed, matching Python's os.urandom(12).
  return randomBytes(NONCE_LENGTH);
}
