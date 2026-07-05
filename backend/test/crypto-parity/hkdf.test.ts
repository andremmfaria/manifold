import assert from "node:assert/strict";
import { hkdfSync } from "node:crypto";
import test from "node:test";

import { vectors } from "./load-vectors.js";

// Top risk of the whole migration (ADR §7 item 4 / plan §11): if HKDF parity fails here,
// every derived key (JWT signing, DEK master, fingerprint, txn dedup/content) diverges.
// `Buffer.alloc(32)` is Node's equivalent of Python's `HKDF(..., salt=None)`: RFC 5869's
// HKDF-Extract defines an absent salt as a zero-filled buffer of HashLen bytes (32 for
// SHA-256), which is exactly what `cryptography`'s HKDF does internally for salt=None.
const ikm = Buffer.from(vectors.hkdf.secret_key, "utf8");
const salt = Buffer.alloc(32);

for (const [label, expectedHex] of Object.entries(vectors.hkdf.outputs)) {
  test(`HKDF-SHA256 byte-identical to Python for info label "${label}"`, () => {
    const info = Buffer.from(label, "utf8");
    const derived = Buffer.from(hkdfSync("sha256", ikm, salt, info, vectors.hkdf.length));
    assert.equal(derived.toString("hex"), expectedHex);
  });
}

test("all 5 load-bearing HKDF info labels are covered by the fixture", () => {
  const expectedLabels = [
    "manifold-jwt-signing",
    "manifold-dek-master",
    "manifold-fingerprint",
    "manifold-txn-dedup",
    "manifold-txn-content",
  ];
  for (const label of expectedLabels) {
    assert.ok(label in vectors.hkdf.outputs, `missing HKDF vector for "${label}"`);
  }
});
