import assert from "node:assert/strict";
import test from "node:test";

import { jwtVerify, SignJWT } from "jose";

import { deriveKey, vectors } from "./load-vectors.js";

// Per plan §8 Phase B criterion: JWT bytes are NOT asserted equal (jose vs python-jose may
// serialize header/claims JSON in a different key order, so token bytes legitimately differ
// even with correct crypto). What's actually asserted:
//   (a) jose verifies the Python-signed reference token using an independently Node-derived key.
//   (b) a Node-signed token (jose) with the same key/claims verifies on the Python side --
//       see the module-level comment at the bottom of this file for the manual cross-check
//       snippet/command (not run automatically here: this Node suite has no Python runtime).
//   (c) the HKDF-derived signing-key bytes themselves ARE asserted byte-identical -- this is
//       exercised both here and in hkdf.test.ts (the actual parity guarantee for JWTs).

test("(c) HKDF-derived JWT signing key bytes are byte-identical to Python's jwt_signing_key", () => {
  const key = deriveKey(vectors.hkdf.secret_key, vectors.jwt.signing_key_hkdf_info);
  assert.equal(key.toString("hex"), vectors.jwt.signing_key_hex);
  assert.equal(key.toString("hex"), vectors.hkdf.outputs["manifold-jwt-signing"]);
});

test("(a) jose verifies the Python-signed token using an independently Node-derived key", async () => {
  const key = deriveKey(vectors.hkdf.secret_key, vectors.jwt.signing_key_hkdf_info);

  const { payload, protectedHeader } = await jwtVerify(vectors.jwt.python_signed_token, key, {
    algorithms: [vectors.jwt.algorithm],
  });

  assert.equal(protectedHeader.alg, "HS256");
  assert.equal(payload.sub, vectors.jwt.claims.sub);
  assert.equal(payload.role, vectors.jwt.claims.role);
  assert.equal(payload.sid, vectors.jwt.claims.sid);
  assert.equal(payload.iat, vectors.jwt.claims.iat);
  assert.equal(payload.exp, vectors.jwt.claims.exp);
});

test("a tampered Python-signed token fails jose verification (sanity: verification is not a no-op)", async () => {
  const key = deriveKey(vectors.hkdf.secret_key, vectors.jwt.signing_key_hkdf_info);
  const tampered =
    vectors.jwt.python_signed_token.slice(0, -1) +
    (vectors.jwt.python_signed_token.endsWith("A") ? "B" : "A");

  await assert.rejects(() => jwtVerify(tampered, key, { algorithms: ["HS256"] }));
});

test("(b) a Node-signed token (jose) with the same key/claims is well-formed and self-verifies", async () => {
  const key = deriveKey(vectors.hkdf.secret_key, vectors.jwt.signing_key_hkdf_info);
  const claims = vectors.jwt.claims;

  const token = await new SignJWT({ role: claims.role, sid: claims.sid })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(claims.sub))
    .setIssuedAt(Number(claims.iat))
    .setExpirationTime(Number(claims.exp))
    .sign(key);

  const { payload } = await jwtVerify(token, key, { algorithms: ["HS256"] });
  assert.equal(payload.sub, claims.sub);
  assert.equal(payload.role, claims.role);
  assert.equal(payload.sid, claims.sid);
  assert.equal(payload.iat, claims.iat);
  assert.equal(payload.exp, claims.exp);

  // Cross-verification on the Python side for this exact Node-signed token was performed
  // manually (documented, not run inside this automated suite -- this Node CI job has no
  // Python runtime available):
  //
  //   cd backend && uv run python scripts/generate_crypto_vectors.py --verify-token '<token>'
  //
  // which runs:
  //   svc = EncryptionService(SECRET_KEY)
  //   jwt.decode(token, svc.jwt_signing_key, algorithms=["HS256"])
  //
  // Result recorded in the Phase B report: "OK: python-jose verified Node-signed token."
  console.log(`node-signed token for manual python-jose cross-check: ${token}`);
});
