import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv } from "node:crypto";
import test from "node:test";

import { vectors } from "./load-vectors.js";

// Manifold's layout (encryption.py encrypt_bytes/decrypt_bytes): nonce(12) || ciphertext || tag(16), no AAD.
function splitCombined(hex: string): { nonce: Buffer; ciphertext: Buffer; tag: Buffer } {
  const buf = Buffer.from(hex, "hex");
  return {
    nonce: buf.subarray(0, 12),
    ciphertext: buf.subarray(12, buf.length - 16),
    tag: buf.subarray(buf.length - 16),
  };
}

test("AES-256-GCM: Node createDecipheriv decrypts Python-generated ciphertext", () => {
  const { key_hex, plaintext_utf8, combined_hex } = vectors.aes_gcm;
  const key = Buffer.from(key_hex, "hex");
  const { nonce, ciphertext, tag } = splitCombined(combined_hex);

  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  assert.equal(decrypted.toString("utf8"), plaintext_utf8);
});

test("AES-256-GCM: Node createCipheriv re-encryption is byte-identical to Python's output (same key/nonce/plaintext -> deterministic ciphertext+tag)", () => {
  const { key_hex, nonce_hex, plaintext_utf8, combined_hex } = vectors.aes_gcm;
  const key = Buffer.from(key_hex, "hex");
  const nonce = Buffer.from(nonce_hex, "hex");

  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(plaintext_utf8, "utf8")),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  const combined = Buffer.concat([nonce, ciphertext, tag]);

  assert.equal(combined.toString("hex"), combined_hex);

  // Round-trip the freshly-encrypted output through Node's own decrypt path too.
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  const roundTripped = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  assert.equal(roundTripped.toString("utf8"), plaintext_utf8);
});

test("AES-256-GCM DEK-shape vector (encrypt_dek real path): Node decrypts a 32-byte DEK payload and reproduces the 60-byte combined layout", () => {
  const { dek_master_key_hex, nonce_hex, plaintext_hex, combined_hex, combined_length } =
    vectors.aes_gcm_dek_shape;
  assert.equal(combined_length, 60, "12 nonce + 32 ciphertext + 16 tag");

  const key = Buffer.from(dek_master_key_hex, "hex");
  const { nonce, ciphertext, tag } = splitCombined(combined_hex);
  assert.equal(nonce.toString("hex"), nonce_hex);
  assert.equal(Buffer.from(combined_hex, "hex").length, 60);

  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  assert.equal(decrypted.toString("hex"), plaintext_hex);
});
