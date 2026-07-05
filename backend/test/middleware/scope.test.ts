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
    const scope = await getAccessibleScope(em, user.id, "accounts", "R");
    assert.deepEqual(Array.from(scope), [user.id]);
  } finally {
    await orm.close();
  }
});

test("getAccessibleScope: includes every owner who granted this user access via AccountAccess (same resource group)", async () => {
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
      resourceGroup: "accounts",
      level: "R",
      grantedAt: now,
    });
    em.create(AccountAccess, {
      ownerUser: em.getReference(User, ownerTwo.id),
      granteeUser: em.getReference(User, grantee.id),
      resourceGroup: "accounts",
      level: "R",
      grantedAt: now,
    });
    await em.flush();

    const scopeEm = orm.em.fork();
    const scope = await getAccessibleScope(scopeEm, grantee.id, "accounts", "R");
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
      resourceGroup: "accounts",
      level: "R",
      grantedAt: new Date(),
    });
    await em.flush();

    const scopeEm = orm.em.fork();
    const ownerScope = await getAccessibleScope(scopeEm, owner.id, "accounts", "R");
    assert.deepEqual(Array.from(ownerScope), [owner.id]);
  } finally {
    await orm.close();
  }
});

test("getAccessibleScope: a grant on one resource group does not leak into another (per-group isolation)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm);
    const grantee = await makeUser(orm);

    const em = orm.em.fork();
    em.create(AccountAccess, {
      ownerUser: em.getReference(User, owner.id),
      granteeUser: em.getReference(User, grantee.id),
      resourceGroup: "alarms",
      level: "RW",
      grantedAt: new Date(),
    });
    await em.flush();

    const scopeEm = orm.em.fork();
    const alarmsScope = await getAccessibleScope(scopeEm, grantee.id, "alarms", "R");
    assert.equal(alarmsScope.has(owner.id), true, "grantee has R (and RW) on alarms");

    const accountsScope = await getAccessibleScope(scopeEm, grantee.id, "accounts", "R");
    assert.equal(
      accountsScope.has(owner.id),
      false,
      "an alarms grant must not imply any access to the owner's accounts",
    );
  } finally {
    await orm.close();
  }
});

test("getAccessibleScope: an R grant satisfies an R requirement but not an RW requirement", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm);
    const grantee = await makeUser(orm);

    const em = orm.em.fork();
    em.create(AccountAccess, {
      ownerUser: em.getReference(User, owner.id),
      granteeUser: em.getReference(User, grantee.id),
      resourceGroup: "transactions",
      level: "R",
      grantedAt: new Date(),
    });
    await em.flush();

    const scopeEm = orm.em.fork();
    const readScope = await getAccessibleScope(scopeEm, grantee.id, "transactions", "R");
    assert.equal(readScope.has(owner.id), true);

    const writeScope = await getAccessibleScope(scopeEm, grantee.id, "transactions", "RW");
    assert.equal(writeScope.has(owner.id), false, "an R grant must not satisfy an RW requirement");
  } finally {
    await orm.close();
  }
});

test("getAccessibleScope: an RW grant satisfies both R and RW requirements", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm);
    const grantee = await makeUser(orm);

    const em = orm.em.fork();
    em.create(AccountAccess, {
      ownerUser: em.getReference(User, owner.id),
      granteeUser: em.getReference(User, grantee.id),
      resourceGroup: "notifiers",
      level: "RW",
      grantedAt: new Date(),
    });
    await em.flush();

    const scopeEm = orm.em.fork();
    const readScope = await getAccessibleScope(scopeEm, grantee.id, "notifiers", "R");
    assert.equal(readScope.has(owner.id), true);

    const writeScope = await getAccessibleScope(scopeEm, grantee.id, "notifiers", "RW");
    assert.equal(writeScope.has(owner.id), true);
  } finally {
    await orm.close();
  }
});

test("getAccessibleScope: the caller always has full RW on their own data regardless of any grant", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const em = orm.em.fork();
    const ownScope = await getAccessibleScope(em, user.id, "identities", "RW");
    assert.deepEqual(Array.from(ownScope), [user.id]);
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
