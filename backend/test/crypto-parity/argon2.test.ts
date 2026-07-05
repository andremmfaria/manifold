import assert from "node:assert/strict";
import test from "node:test";

import argon2 from "argon2";

import { vectors } from "./load-vectors.js";

test("argon2.verify succeeds against the real passlib-generated hash, unmodified", async () => {
  const { password, hash } = vectors.argon2;
  const ok = await argon2.verify(hash, password);
  assert.equal(ok, true);
});

test("argon2.verify fails for a wrong password against the same hash", async () => {
  const { hash } = vectors.argon2;
  const ok = await argon2.verify(hash, "definitely-not-the-password");
  assert.equal(ok, false);
});

test("hash carries passlib's m=65536,t=3,p=4 argon2id PHC parameters", () => {
  const { hash, params } = vectors.argon2;
  assert.ok(hash.startsWith(`$argon2id$v=19$m=${params.m},t=${params.t},p=${params.p}$`));
});
