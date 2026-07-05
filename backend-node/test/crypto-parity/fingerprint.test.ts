import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import { deriveKey, vectors } from "./load-vectors.js";

test("HMAC-SHA256 fingerprint output matches Python exactly for the same preimage", () => {
  const { secret_key, user_id, id_type, normalized_value, hmac_hex } = vectors.fingerprint;

  const key = deriveKey(secret_key, "manifold-fingerprint");
  const preimage = `${user_id}:${id_type}:${normalized_value}`;
  const digest = createHmac("sha256", key).update(preimage, "utf8").digest("hex");

  assert.equal(digest, hmac_hex);
});
