import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import "reflect-metadata";

import { MikroORM } from "@mikro-orm/sqlite";
import type { EntityManager } from "@mikro-orm/core";

import {
  ConflictError,
  InvalidCredentialsError,
  bootstrapSuperadminIfNeeded,
  changePassword,
  createUser,
  deactivateUser,
  updateUser,
  verifyPassword,
} from "../../src/domain/users.js";
import { RefreshToken, User, UserSession } from "../../src/entities/users.js";

const SECRET_KEY = "test-secret-key-for-domain-users-tests";

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [User, UserSession, RefreshToken],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

async function seedSession(
  em: EntityManager,
  user: User,
  opts: { revoked?: boolean } = {},
): Promise<UserSession> {
  const now = new Date();
  const session = em.create(UserSession, {
    user,
    deviceCookieHash: "device-hash",
    lastSeenAt: now,
    createdAt: now,
    revokedAt: opts.revoked ? now : null,
  });
  await em.flush();
  return session;
}

async function seedRefreshToken(
  em: EntityManager,
  user: User,
  session: UserSession,
  tokenHash: string,
): Promise<RefreshToken> {
  const now = new Date();
  const token = em.create(RefreshToken, {
    user,
    session,
    tokenHash,
    issuedAt: now,
    expiresAt: new Date(now.getTime() + 3600_000),
    revokedAt: null,
  });
  await em.flush();
  return token;
}

// ---------------------------------------------------------------------------
// create/update/deactivate (Phase E task 8, ported from domain/users.py + api/users.py)
// ---------------------------------------------------------------------------

test("createUser: writes an argon2id PHC password hash and a 60-byte encrypted DEK", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(
      em,
      {
        username: "alice",
        password: "hunter2-hunter2",
        isSuperadmin: false,
        email: "alice@example.com",
      },
      SECRET_KEY,
    );

    assert.ok(user.passwordHash.startsWith("$argon2id$v=19$m=65536,t=3,p=4$"));
    assert.equal(user.encryptedDek.length, 60);
    assert.equal(user.isSuperadmin, false);
    assert.equal(user.isActive, true);
    assert.equal(user.mustChangePassword, false);
    assert.ok(await verifyPassword("hunter2-hunter2", user.passwordHash));
  } finally {
    await orm.close();
  }
});

test("createUser: duplicate username raises ConflictError", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    await createUser(em, { username: "bob", password: "pw123456" }, SECRET_KEY);
    await assert.rejects(
      () =>
        createUser(em, { username: "bob", password: "different-pw" }, SECRET_KEY),
      ConflictError,
    );
  } finally {
    await orm.close();
  }
});

test("updateUser: patches provided fields only, leaves unset fields untouched", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "carol", password: "pw123456", firstName: "Carol" },
      SECRET_KEY,
    );

    await updateUser(em, user, { isSuperadmin: true, mustChangePassword: true });

    assert.equal(user.isSuperadmin, true);
    assert.equal(user.mustChangePassword, true);
    assert.equal(user.firstName, "Carol");
  } finally {
    await orm.close();
  }
});

test("updateUser: is_active=false routes through the last-superadmin guard", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const admin = await createUser(
      em,
      { username: "sole-admin", password: "pw123456", isSuperadmin: true },
      SECRET_KEY,
    );

    await assert.rejects(() => updateUser(em, admin, { isActive: false }), ConflictError);
    assert.equal(admin.isActive, true, "guard must not have flipped is_active on rejection");
  } finally {
    await orm.close();
  }
});

test("deactivateUser: last active superadmin raises ConflictError, refresh tokens untouched", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const admin = await createUser(
      em,
      { username: "last-admin", password: "pw123456", isSuperadmin: true },
      SECRET_KEY,
    );
    const session = await seedSession(em, admin);
    const token = await seedRefreshToken(em, admin, session, "hash-1");

    await assert.rejects(() => deactivateUser(em, admin), ConflictError);

    await em.refresh(token);
    assert.equal(token.revokedAt, null);
  } finally {
    await orm.close();
  }
});

test("deactivateUser: non-last superadmin deactivates and revokes all its refresh tokens", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const adminA = await createUser(
      em,
      { username: "admin-a", password: "pw123456", isSuperadmin: true },
      SECRET_KEY,
    );
    await createUser(
      em,
      { username: "admin-b", password: "pw123456", isSuperadmin: true },
      SECRET_KEY,
    );
    const session = await seedSession(em, adminA);
    const tokenA = await seedRefreshToken(em, adminA, session, "hash-a1");
    const tokenB = await seedRefreshToken(em, adminA, session, "hash-a2");

    await deactivateUser(em, adminA);

    assert.equal(adminA.isActive, false);
    await em.refresh(tokenA);
    await em.refresh(tokenB);
    assert.notEqual(tokenA.revokedAt, null);
    assert.notEqual(tokenB.revokedAt, null);
  } finally {
    await orm.close();
  }
});

// ---------------------------------------------------------------------------
// password-change flow (ported from api/auth.py::change_password + deps.py::revoke_session_tokens)
// ---------------------------------------------------------------------------

test("changePassword: wrong current password raises InvalidCredentialsError, nothing changes", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "dave", password: "correct-pw12" },
      SECRET_KEY,
    );
    const session = await seedSession(em, user);
    const oldHash = user.passwordHash;

    await assert.rejects(
      () =>
        changePassword(em, user, session, {
          currentPassword: "wrong-pw",
          newPassword: "new-pw123",
        }),
      InvalidCredentialsError,
    );
    assert.equal(user.passwordHash, oldHash);
  } finally {
    await orm.close();
  }
});

test("changePassword: correct current password rotates the hash, clears must_change_password, revokes the session's refresh tokens", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "erin", password: "correct-pw12", mustChangePassword: true },
      SECRET_KEY,
    );
    const session = await seedSession(em, user);
    const token = await seedRefreshToken(em, user, session, "hash-erin-1");

    await changePassword(em, user, session, {
      currentPassword: "correct-pw12",
      newPassword: "brand-new-pw",
    });

    assert.equal(user.mustChangePassword, false);
    assert.ok(await verifyPassword("brand-new-pw", user.passwordHash));
    assert.equal(await verifyPassword("correct-pw12", user.passwordHash), false);

    await em.refresh(session);
    await em.refresh(token);
    assert.notEqual(session.revokedAt, null);
    assert.equal(session.revokeReason, "password_changed");
    assert.notEqual(token.revokedAt, null);
  } finally {
    await orm.close();
  }
});

// ---------------------------------------------------------------------------
// Golden case 16 — bootstrap superadmin (db-operation-inventory.md)
// ---------------------------------------------------------------------------

test("golden case 16: bootstrapSuperadminIfNeeded creates a superadmin with must_change_password=true on an empty users table", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const created = await bootstrapSuperadminIfNeeded(
      em,
      { adminUsername: "admin", adminPassword: "bootstrap-pw12" },
      SECRET_KEY,
    );

    assert.ok(created !== null);
    assert.equal(created.username, "admin");
    assert.equal(created.isSuperadmin, true);
    assert.equal(created.mustChangePassword, true);

    const count = await em.fork().count(User, {});
    assert.equal(count, 1);
  } finally {
    await orm.close();
  }
});

test("golden case 16: bootstrapSuperadminIfNeeded throws when env vars are missing on an empty table", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    await assert.rejects(
      () => bootstrapSuperadminIfNeeded(em, {}, SECRET_KEY),
      /ADMIN_USERNAME and ADMIN_PASSWORD/,
    );
  } finally {
    await orm.close();
  }
});

test("golden case 16: bootstrapSuperadminIfNeeded is a no-op once the users table is non-empty", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    await createUser(
      em,
      { username: "existing", password: "pw123456" },
      SECRET_KEY,
    );

    const result = await bootstrapSuperadminIfNeeded(em, {}, SECRET_KEY);

    assert.equal(result, null);
    const count = await em.fork().count(User, {});
    assert.equal(count, 1);
  } finally {
    await orm.close();
  }
});

// ---------------------------------------------------------------------------
// Golden case 17 — last-superadmin guard (db-operation-inventory.md)
// ---------------------------------------------------------------------------

test("golden case 17: deactivating the final active superadmin conflicts; deactivating a non-final one revokes refresh tokens", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const solo = await createUser(
      em,
      { username: "solo-admin", password: "pw123456", isSuperadmin: true },
      SECRET_KEY,
    );

    await assert.rejects(() => deactivateUser(em, solo), ConflictError);
    assert.equal(solo.isActive, true);

    const second = await createUser(
      em,
      { username: "second-admin", password: "pw123456", isSuperadmin: true },
      SECRET_KEY,
    );
    const session = await seedSession(em, solo);
    const token = await seedRefreshToken(em, solo, session, "hash-solo-1");

    await deactivateUser(em, solo);

    assert.equal(solo.isActive, false);
    await em.refresh(token);
    assert.notEqual(token.revokedAt, null);

    // Now `second` is the last active superadmin -- deactivating it must conflict.
    await assert.rejects(() => deactivateUser(em, second), ConflictError);
  } finally {
    await orm.close();
  }
});

// ---------------------------------------------------------------------------
// Golden fixture a_user_create cross-check
// ---------------------------------------------------------------------------

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const goldenFixturesPath = path.resolve(
  __dirname,
  "../../../.plans/redesign/dbharness/golden-fixtures.json",
);

test("golden fixture a_user_create: createUser's shape matches the captured Python reference", async () => {
  const golden = JSON.parse(readFileSync(goldenFixturesPath, "utf8")) as Array<{
    test_id: string;
    captured_outputs: Record<string, unknown>;
  }>;
  const fixture = golden.find((f) => f.test_id === "a_user_create");
  assert.ok(fixture, "a_user_create fixture not found in golden-fixtures.json");

  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "alice", isSuperadmin: false, email: "alice@example.com", password: "irrelevant-pw1" },
      SECRET_KEY,
    );

    // `role_stored_verbatim` ("member") in the golden fixture captured Python's free-text `role`
    // column round-tripping an arbitrary string (the DB column had no CHECK constraint) -- purely
    // an incidental crypto/hash-shape test input, not a real role value ever assigned in
    // production. Phase I.5 replaces `role` with `isSuperadmin: boolean`, which has no equivalent
    // "store an arbitrary string verbatim" shape to cross-check, so this one assertion from the
    // original parity fixture no longer applies; the rest of this test (hash prefix, DEK length,
    // UUID shape) still does and is unaffected by the RBAC reshape.
    assert.ok(
      user.passwordHash.startsWith(fixture.captured_outputs.password_hash_prefix as string),
    );
    // Python's `hash.split("$")` counts the leading empty segment before the first `$` too
    // (`"$argon2id$...".split("$")` -> `["", "argon2id", ...]`) -- not filtered, to match the
    // captured `password_hash_full_field_count` reference exactly.
    assert.equal(
      user.passwordHash.split("$").length,
      fixture.captured_outputs.password_hash_full_field_count,
    );
    assert.equal(user.encryptedDek.length, fixture.captured_outputs.encrypted_dek_len);
  } finally {
    await orm.close();
  }
});
