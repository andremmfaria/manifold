import assert from "node:assert/strict";
import test from "node:test";

import { enforceIdleTimeout, BUMP_THROTTLE_SECONDS } from "../../src/auth/session.js";
import { AuthError } from "../../src/auth/errors.js";
import { InstanceSessionSettings } from "../../src/entities/instance.js";
import { UserSession } from "../../src/entities/users.js";
import {
  buildTestApp,
  makeOrm,
  makeUser,
  requestJson,
  signTestAccessToken,
} from "./test-helpers.js";

/**
 * Golden test case 19 (db-operation-inventory.md): "Idle-timeout throttled bump — authed request
 * within 30s does NOT write; beyond 30s UPDATE+commit; past idle_expires_at → revoke+401." Ported
 * from `deps.py::_enforce_idle_timeout`.
 */

async function seedSession(
  orm: Awaited<ReturnType<typeof makeOrm>>,
  userId: string,
  opts: { lastSeenAt?: Date; idleExpiresAt?: Date | null; revokedAt?: Date | null } = {},
): Promise<UserSession> {
  const em = orm.em.fork();
  const now = new Date();
  const session = em.create(UserSession, {
    user: em.getReference((await import("../../src/entities/users.js")).User, userId),
    deviceCookieHash: "device-hash",
    lastSeenAt: opts.lastSeenAt ?? now,
    createdAt: now,
    idleExpiresAt: opts.idleExpiresAt ?? new Date(now.getTime() + 900_000),
    revokedAt: opts.revokedAt ?? null,
  });
  await em.flush();
  return session;
}

test("golden 19a: within the 30s throttle window, last_seen_at/idle_expires_at are NOT rewritten", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const originalLastSeen = new Date(Date.now() - 5_000); // 5s ago, inside the 30s window
    const originalIdleExpiry = new Date(Date.now() + 900_000);
    const session = await seedSession(orm, user.id, {
      lastSeenAt: originalLastSeen,
      idleExpiresAt: originalIdleExpiry,
    });

    const em = orm.em.fork();
    const updated = await enforceIdleTimeout(em, session.id, 900);
    assert.equal(updated.lastSeenAt.getTime(), originalLastSeen.getTime());
    assert.equal(updated.idleExpiresAt?.getTime(), originalIdleExpiry.getTime());
  } finally {
    await orm.close();
  }
});

test("golden 19b: beyond the 30s throttle window, last_seen_at/idle_expires_at ARE bumped", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const staleLastSeen = new Date(Date.now() - (BUMP_THROTTLE_SECONDS + 5) * 1000);
    const session = await seedSession(orm, user.id, { lastSeenAt: staleLastSeen });

    const em = orm.em.fork();
    const before = Date.now();
    const updated = await enforceIdleTimeout(em, session.id, 900);
    assert.ok(updated.lastSeenAt.getTime() >= before);
    assert.ok(updated.idleExpiresAt !== null && updated.idleExpiresAt !== undefined);
    // idle_expires_at should be ~900s (the configured/default ttl) from now, not from the stale bump.
    const expectedExpiry = updated.lastSeenAt.getTime() + 900_000;
    assert.equal(updated.idleExpiresAt!.getTime(), expectedExpiry);

    // Durable: re-reading in a fresh fork sees the bumped values (matches Python's `await
    // session.commit()` inside `_enforce_idle_timeout`).
    const rereadEm = orm.em.fork();
    const reread = await rereadEm.findOneOrFail(UserSession, { id: session.id });
    assert.equal(reread.lastSeenAt.getTime(), updated.lastSeenAt.getTime());
  } finally {
    await orm.close();
  }
});

test("golden 19c: idle_expires_at in the past -> revokes all session tokens and throws idle_timeout", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const expiredAt = new Date(Date.now() - 1000);
    const session = await seedSession(orm, user.id, { idleExpiresAt: expiredAt });

    const em = orm.em.fork();
    await assert.rejects(
      () => enforceIdleTimeout(em, session.id, 900),
      (err: unknown) => err instanceof AuthError && err.code === "idle_timeout",
    );

    const rereadEm = orm.em.fork();
    const reread = await rereadEm.findOneOrFail(UserSession, { id: session.id });
    assert.notEqual(reread.revokedAt, null);
    assert.equal(reread.revokeReason, "idle_timeout");
  } finally {
    await orm.close();
  }
});

test("golden 19d: an already-revoked session -> throws session_revoked, not idle_timeout", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const session = await seedSession(orm, user.id, { revokedAt: new Date() });

    const em = orm.em.fork();
    await assert.rejects(
      () => enforceIdleTimeout(em, session.id, 900),
      (err: unknown) => err instanceof AuthError && err.code === "session_revoked",
    );
  } finally {
    await orm.close();
  }
});

test("golden 19e: getIdleTtlSeconds honors an InstanceSessionSettings override, not just the default", async () => {
  const orm = await makeOrm();
  try {
    const settingsEm = orm.em.fork();
    settingsEm.create(InstanceSessionSettings, { id: "default", idleTtlSeconds: 60 });
    await settingsEm.flush();

    const user = await makeUser(orm);
    const staleLastSeen = new Date(Date.now() - (BUMP_THROTTLE_SECONDS + 5) * 1000);
    const session = await seedSession(orm, user.id, { lastSeenAt: staleLastSeen });

    const em = orm.em.fork();
    const updated = await enforceIdleTimeout(em, session.id, 900);
    const expectedExpiry = updated.lastSeenAt.getTime() + 60_000;
    assert.equal(updated.idleExpiresAt!.getTime(), expectedExpiry);
  } finally {
    await orm.close();
  }
});

// ---------------------------------------------------------------------------
// End-to-end through the HTTP auth chain (not just the unit-level helper above).
// ---------------------------------------------------------------------------

test("golden 19f (HTTP): a request with a sid tied to an idle-expired session 401s with idle_timeout", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const session = await seedSession(orm, user.id, { idleExpiresAt: new Date(Date.now() - 1000) });
    const token = await signTestAccessToken({ sub: user.id, isSuperadmin: user.isSuperadmin, sid: session.id });
    const app = buildTestApp(orm);
    const res = await requestJson(app, { method: "GET", path: "/api/v1/accounts", bearer: token });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { detail: { error: "idle_timeout" } });
  } finally {
    await orm.close();
  }
});

test("golden 19g (HTTP): a request with a sid tied to a revoked session 401s with session_revoked", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const session = await seedSession(orm, user.id, { revokedAt: new Date() });
    const token = await signTestAccessToken({ sub: user.id, isSuperadmin: user.isSuperadmin, sid: session.id });
    const app = buildTestApp(orm);
    const res = await requestJson(app, { method: "GET", path: "/api/v1/accounts", bearer: token });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { detail: { error: "session_revoked" } });
  } finally {
    await orm.close();
  }
});
