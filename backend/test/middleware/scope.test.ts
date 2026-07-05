import assert from "node:assert/strict";
import test from "node:test";

import { OutOfScopeError } from "../../src/auth/errors.js";
import { assertInScope, getAccessibleScope, resolveOwnerUserId } from "../../src/auth/scope.js";
import { AccountAccess, User } from "../../src/entities/users.js";
import { makeOrm, makeUser } from "./test-helpers.js";

/**
 * Port of `manifold.domain.ownership` (`get_accessible_scope`, `resolve_owner_user_id`), plus the
 * 404-not-403 rule. Cross-user access-denial semantics mirror the parity inventory's
 * `test_users`/`test_auth` suites' scope-related cases.
 */

test("getAccessibleScope: a user with no grants only sees their own id", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const em = orm.em.fork();
    const scope = await getAccessibleScope(em, user.id);
    assert.deepEqual(Array.from(scope), [user.id]);
  } finally {
    await orm.close();
  }
});

test("getAccessibleScope: includes every owner who granted this user access via AccountAccess", async () => {
  const orm = await makeOrm();
  try {
    const grantee = await makeUser(orm);
    const ownerOne = await makeUser(orm);
    const ownerTwo = await makeUser(orm);
    const unrelatedOwner = await makeUser(orm);

    const em = orm.em.fork();
    const now = new Date();
    em.create(AccountAccess, {
      ownerUser: em.getReference(User, ownerOne.id),
      granteeUser: em.getReference(User, grantee.id),
      role: "viewer",
      grantedAt: now,
    });
    em.create(AccountAccess, {
      ownerUser: em.getReference(User, ownerTwo.id),
      granteeUser: em.getReference(User, grantee.id),
      role: "viewer",
      grantedAt: now,
    });
    await em.flush();

    const scopeEm = orm.em.fork();
    const scope = await getAccessibleScope(scopeEm, grantee.id);
    assert.deepEqual(new Set(scope), new Set([grantee.id, ownerOne.id, ownerTwo.id]));
    assert.equal(scope.has(unrelatedOwner.id), false);
  } finally {
    await orm.close();
  }
});

test("getAccessibleScope: a grant TO someone else does not widen the grantor's own scope", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm);
    const grantee = await makeUser(orm);

    const em = orm.em.fork();
    em.create(AccountAccess, {
      ownerUser: em.getReference(User, owner.id),
      granteeUser: em.getReference(User, grantee.id),
      role: "viewer",
      grantedAt: new Date(),
    });
    await em.flush();

    const scopeEm = orm.em.fork();
    const ownerScope = await getAccessibleScope(scopeEm, owner.id);
    assert.deepEqual(Array.from(ownerScope), [owner.id]);
  } finally {
    await orm.close();
  }
});

test("resolveOwnerUserId: reads the `user`/`ownerUser` reference property, unwrapping `.id`", () => {
  const fakeAccount = { user: { id: "abc-123" } };
  assert.equal(resolveOwnerUserId(fakeAccount), "abc-123");

  const fakeGrant = { ownerUser: { id: "def-456" } };
  assert.equal(resolveOwnerUserId(fakeGrant), "def-456");

  // A raw string is accepted too (defensive -- some call sites may already have unwrapped it).
  assert.equal(resolveOwnerUserId({ user: "raw-id" }), "raw-id");

  assert.equal(resolveOwnerUserId({}), null);
  assert.equal(resolveOwnerUserId(null), null);
});

test("assertInScope: 404-not-403 -- an out-of-scope owner id throws OutOfScopeError (status 404)", () => {
  const scope = new Set(["owner-a"]);
  assert.throws(() => assertInScope(scope, "owner-b"), OutOfScopeError);
  try {
    assertInScope(scope, "owner-b");
    assert.fail("expected assertInScope to throw");
  } catch (err) {
    assert.ok(err instanceof OutOfScopeError);
    assert.equal(err.status, 404);
    assert.equal(err.code, "not_found");
  }
});

test("assertInScope: an in-scope owner id does not throw", () => {
  const scope = new Set(["owner-a", "owner-b"]);
  assert.doesNotThrow(() => assertInScope(scope, "owner-b"));
});
