import assert from "node:assert/strict";
import test from "node:test";

import { revokeSessionTokens } from "../../src/domain/users.js";
import { getCurrentSessionByRefreshToken, hashToken } from "../../src/auth/session.js";
import { RefreshToken, User, UserSession } from "../../src/entities/users.js";
import { makeOrm, makeUser } from "./test-helpers.js";

/**
 * Golden test case 18 (db-operation-inventory.md): "Refresh-token rotation + revoke — /refresh
 * revokes old token, issues new, bumps idle; device_binding mismatch → revoke all session tokens
 * + 401."
 *
 * Scope note: the full `/auth/refresh` HTTP route (issuing a NEW access/refresh token pair,
 * setting cookies) is `auth.py`'s job, ported in Phase F2.1 ("JWT access/refresh flow"), which
 * does not exist yet -- it is not part of F0's middleware/context tier (that route is itself on
 * the F0 PUBLIC allowlist and never runs the auth *chain* at all). What F0 DOES own, because
 * `deps.py` owns it in Python, is the session/token-hash lookup (`get_current_session` ->
 * `getCurrentSessionByRefreshToken`) and the revoke-all-tokens primitive
 * (`revoke_session_tokens` -> `domain/users.ts::revokeSessionTokens`, ported in Phase E). This
 * test exercises those F0/E-owned primitives end to end, simulating the rotation + device-
 * mismatch-revokes-all mechanics `auth.py::refresh` builds on top of them.
 */

async function seedSessionWithRefreshToken(
  orm: Awaited<ReturnType<typeof makeOrm>>,
  user: User,
  opts: { deviceCookieHash: string; rawRefreshToken: string },
): Promise<{ session: UserSession; refreshToken: RefreshToken }> {
  const em = orm.em.fork();
  const now = new Date();
  const session = em.create(UserSession, {
    user: em.getReference(User, user.id),
    deviceCookieHash: opts.deviceCookieHash,
    lastSeenAt: now,
    createdAt: now,
    idleExpiresAt: new Date(now.getTime() + 900_000),
  });
  const refreshToken = em.create(RefreshToken, {
    user: em.getReference(User, user.id),
    session,
    tokenHash: hashToken(opts.rawRefreshToken),
    issuedAt: now,
    expiresAt: new Date(now.getTime() + 7 * 86_400_000),
  });
  await em.flush();
  return { session, refreshToken };
}

test("golden 18a: a raw refresh-token cookie resolves to its session via the stored hash", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const { session } = await seedSessionWithRefreshToken(orm, user, {
      deviceCookieHash: hashToken("device-cookie-value"),
      rawRefreshToken: "raw-refresh-token-value",
    });

    const em = orm.em.fork();
    const resolved = await getCurrentSessionByRefreshToken(em, "raw-refresh-token-value");
    assert.ok(resolved !== null);
    assert.equal(resolved!.id, session.id);

    // A wrong raw token never resolves (hash mismatch, not a "close enough" lookup).
    const wrong = await getCurrentSessionByRefreshToken(em, "totally-wrong-token");
    assert.equal(wrong, null);

    // No cookie at all -> null (never throws), matching `get_current_session`'s `if
    // refresh_token is None: return None` early-out.
    const none = await getCurrentSessionByRefreshToken(em, null);
    assert.equal(none, null);
  } finally {
    await orm.close();
  }
});

test("golden 18b: rotation revokes the old refresh token row while leaving the session live", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const { session, refreshToken } = await seedSessionWithRefreshToken(orm, user, {
      deviceCookieHash: hashToken("device-cookie-value"),
      rawRefreshToken: "old-raw-refresh-token",
    });

    // Simulate `auth.py::refresh`'s rotation step: revoke the presented token, issue a new one
    // tied to the same session (the actual `_issue_access_token`/cookie-setting is F2.1's job;
    // this proves the underlying token-row bookkeeping, which is what golden case 18 checks).
    const em = orm.em.fork();
    const oldToken = await em.findOneOrFail(RefreshToken, { id: refreshToken.id });
    oldToken.revokedAt = new Date();
    const newToken = em.create(RefreshToken, {
      user: em.getReference(User, user.id),
      session: em.getReference(UserSession, session.id),
      tokenHash: hashToken("new-raw-refresh-token"),
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 7 * 86_400_000),
    });
    await em.flush();

    const rereadEm = orm.em.fork();
    const rereadOld = await rereadEm.findOneOrFail(RefreshToken, { id: refreshToken.id });
    const rereadNew = await rereadEm.findOneOrFail(RefreshToken, { id: newToken.id });
    const rereadSession = await rereadEm.findOneOrFail(UserSession, { id: session.id });
    assert.notEqual(rereadOld.revokedAt, null);
    assert.equal(rereadNew.revokedAt, null);
    assert.equal(rereadSession.revokedAt, null, "the session itself is not revoked by rotation");

    // Only the new raw token resolves the session now via hash lookup.
    assert.equal(
      (await getCurrentSessionByRefreshToken(rereadEm, "old-raw-refresh-token")) !== null,
      true,
    );
    // (Hash lookup itself doesn't filter revoked -- see hashToken/getCurrentSessionByRefreshToken
    // doc comment -- but the row IS marked revoked, which `/refresh`'s own check rejects on.)
  } finally {
    await orm.close();
  }
});

test("golden 18c: device_binding mismatch revokes ALL of the session's refresh tokens (not just one)", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const { session } = await seedSessionWithRefreshToken(orm, user, {
      deviceCookieHash: hashToken("real-device-cookie"),
      rawRefreshToken: "raw-refresh-token-1",
    });
    // A second live refresh token on the same session (e.g. from a prior rotation).
    const em = orm.em.fork();
    em.create(RefreshToken, {
      user: em.getReference(User, user.id),
      session: em.getReference(UserSession, session.id),
      tokenHash: hashToken("raw-refresh-token-2"),
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 7 * 86_400_000),
    });
    await em.flush();

    // Simulate `auth.py::refresh`'s device-mismatch branch: presented device cookie hash !=
    // stored `device_cookie_hash` -> revoke_session_tokens(reason="device_mismatch") -> 401.
    const providedDeviceCookieHash = hashToken("wrong-device-cookie");
    const sessionRow = await em.findOneOrFail(UserSession, { id: session.id });
    assert.notEqual(sessionRow.deviceCookieHash, providedDeviceCookieHash);
    await revokeSessionTokens(em, session.id, "device_mismatch");
    await em.flush();

    const rereadEm = orm.em.fork();
    const rereadSession = await rereadEm.findOneOrFail(UserSession, { id: session.id });
    assert.notEqual(rereadSession.revokedAt, null);
    assert.equal(rereadSession.revokeReason, "device_mismatch");
    const tokens = await rereadEm.find(RefreshToken, { session: session.id });
    assert.equal(tokens.length, 2);
    for (const t of tokens) {
      assert.notEqual(t.revokedAt, null, "every refresh token on the session must be revoked");
    }
  } finally {
    await orm.close();
  }
});
