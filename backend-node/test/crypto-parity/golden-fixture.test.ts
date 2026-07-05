import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import test from "node:test";

import { vectors } from "./load-vectors.js";

// Sanity-check the synthetic vectors above against the harness's real-code-path golden
// fixture (dbharness/golden-fixtures.json's a_user_create, captured from create_user_record).
// This is additive to the synthetic vectors, not a replacement (plan §8 Phase B, round-4).
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const goldenFixturesPath = path.resolve(
  __dirname,
  "../../../.plans/redesign/dbharness/golden-fixtures.json",
);

test("golden fixture cross-check: a_user_create's Argon2 PHC prefix matches our Argon2 vector's params", () => {
  const golden = JSON.parse(readFileSync(goldenFixturesPath, "utf8")) as Array<{
    test_id: string;
    captured_outputs: Record<string, unknown>;
  }>;
  const fixture = golden.find((f) => f.test_id === "a_user_create");
  assert.ok(fixture, "a_user_create fixture not found in golden-fixtures.json");

  const expectedPrefix = fixture.captured_outputs.password_hash_prefix as string;
  assert.equal(expectedPrefix, "$argon2id$v=19$m=65536,t=3,p=4$");
  assert.ok(vectors.argon2.hash.startsWith(expectedPrefix));
});

test("golden fixture cross-check: a_user_create's encrypted_dek length (60 = 12 nonce + 32 ct + 16 tag) matches our DEK-shaped AES-GCM vector", () => {
  const golden = JSON.parse(readFileSync(goldenFixturesPath, "utf8")) as Array<{
    test_id: string;
    captured_outputs: Record<string, unknown>;
  }>;
  const fixture = golden.find((f) => f.test_id === "a_user_create");
  assert.ok(fixture, "a_user_create fixture not found in golden-fixtures.json");

  const expectedLen = fixture.captured_outputs.encrypted_dek_len as number;
  assert.equal(expectedLen, 60);
  assert.equal(vectors.aes_gcm_dek_shape.combined_length, expectedLen);
  assert.equal(Buffer.from(vectors.aes_gcm_dek_shape.combined_hex, "hex").length, expectedLen);
});
