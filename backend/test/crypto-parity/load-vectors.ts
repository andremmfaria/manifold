import { hkdfSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// Loaded via fs+JSON.parse rather than a JSON import attribute so this works
// identically across the tsx/node/test-runner combinations used by `npm test`,
// without depending on `with { type: "json" }` support.
const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const vectors = JSON.parse(readFileSync(path.join(__dirname, "vectors.json"), "utf8")) as {
  hkdf: {
    secret_key: string;
    salt: null;
    length: number;
    outputs: Record<string, string>;
  };
  aes_gcm: {
    key_hex: string;
    nonce_hex: string;
    plaintext_utf8: string;
    combined_hex: string;
    layout: string;
  };
  aes_gcm_dek_shape: {
    dek_master_key_hex: string;
    nonce_hex: string;
    plaintext_hex: string;
    combined_hex: string;
    combined_length: number;
  };
  argon2: {
    password: string;
    hash: string;
    params: { m: number; t: number; p: number };
  };
  jwt: {
    claims: Record<string, string | number>;
    algorithm: string;
    signing_key_hex: string;
    signing_key_hkdf_info: string;
    python_signed_token: string;
  };
  fingerprint: {
    user_id: string;
    id_type: string;
    normalized_value: string;
    secret_key: string;
    hmac_hex: string;
  };
};

/**
 * Node equivalent of Python's `cryptography` HKDF with `salt=None`: HKDF-Extract
 * (RFC 5869 §2.2) defaults an absent salt to a zero-filled buffer of HashLen bytes
 * (32 for SHA-256) -- this is NOT an approximation, it is the spec-defined behavior
 * `cryptography`'s HKDF implements internally. Hence `Buffer.alloc(32)` here.
 */
export function deriveKey(secretKey: string, info: string): Buffer {
  const ikm = Buffer.from(secretKey, "utf8");
  const salt = Buffer.alloc(32);
  const derived = hkdfSync("sha256", ikm, salt, Buffer.from(info, "utf8"), 32);
  return Buffer.from(derived);
}
