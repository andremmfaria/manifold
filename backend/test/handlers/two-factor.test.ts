import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";

import { TOTP, Secret } from "otpauth";

import { makeOrm, makeUser, buildApp, request } from "./test-helpers.js";

async function login(app: Express, username: string, password: string) {
  return request(app, {
    method: "POST",
    path: "/api/v1/auth/login",
    body: { username, password },
  });
}

async function loginOk(app: Express, username: string, password: string) {
  const res = await login(app, username, password);
  assert.equal(res.status, 200);
  return res.cookies;
}

/** `stepOffsetMs` lets a caller generate a code for a DIFFERENT 30s TOTP step than "right now"
 *  without a real sleep -- e.g. `totpCodeFor(secret, 30_000)` generates the NEXT step's code,
 *  which still validates (server-side `window:1` accepts +/-1 step from its own real "now",
 *  which has only advanced by milliseconds by the time the request lands) while being a
 *  genuinely different step number than one consumed moments earlier by `confirmTotp` in the
 *  same fast test -- avoiding a false "replay" rejection that would only ever happen in a test
 *  running faster than one real TOTP period, never in real usage (confirm and a subsequent login
 *  are realistically seconds-to-hours apart for an actual human). */
function totpCodeFor(secretBase32: string, stepOffsetMs = 0): string {
  return new TOTP({ secret: Secret.fromBase32(secretBase32) }).generate({
    timestamp: Date.now() + stepOffsetMs,
  });
}

/** Enrolls + confirms TOTP for an already-logged-in user; returns the secret and the 10 raw
 *  recovery codes from confirmation, so callers can generate fresh codes / exercise recovery. */
async function enrollAndConfirmTotp(
  app: Express,
  cookies: Record<string, string>,
  password: string,
): Promise<{ secret: string; recoveryCodes: string[] }> {
  const enrollRes = await request(app, {
    method: "POST",
    path: "/api/v1/auth/2fa/totp/enroll",
    cookies,
    body: { current_password: password },
  });
  assert.equal(enrollRes.status, 200, JSON.stringify(enrollRes.body));
  const secret = (enrollRes.body as { secret: string }).secret;

  const confirmRes = await request(app, {
    method: "POST",
    path: "/api/v1/auth/2fa/totp/confirm",
    cookies,
    body: { code: totpCodeFor(secret) },
  });
  assert.equal(confirmRes.status, 200, JSON.stringify(confirmRes.body));
  const recoveryCodes = (confirmRes.body as { recovery_codes: string[] }).recovery_codes;
  assert.equal(recoveryCodes.length, 10);
  return { secret, recoveryCodes };
}

test("login: unchanged (TokenResponse, full session cookies) for a user with no 2FA enrolled", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "nofa", password: "nofa-password-1" });
    const app = buildApp(orm);
    const res = await login(app, "nofa", "nofa-password-1");
    assert.equal(res.status, 200);
    assert.ok((res.body as { access_token?: string }).access_token);
    assert.ok(res.cookies.access_token);
    assert.ok(res.cookies.refresh_token);
    assert.ok(res.cookies.device_binding);
    assert.equal(res.cookies.mfa_token, undefined);
  } finally {
    await orm.close();
  }
});

test("2FA enrollment: step-up rejects the wrong current_password; TOTP status reflects enroll->confirm", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "enroller", password: "enroller-password-1" });
    const app = buildApp(orm);
    const cookies = await loginOk(app, "enroller", "enroller-password-1");

    const badStepUp = await request(app, {
      method: "POST",
      path: "/api/v1/auth/2fa/totp/enroll",
      cookies,
      body: { current_password: "totally-wrong" },
    });
    assert.equal(badStepUp.status, 401);

    const statusBefore = await request(app, {
      method: "GET",
      path: "/api/v1/auth/2fa/status",
      cookies,
    });
    assert.equal((statusBefore.body as { totp_enabled: boolean }).totp_enabled, false);

    await enrollAndConfirmTotp(app, cookies, "enroller-password-1");

    const statusAfter = await request(app, {
      method: "GET",
      path: "/api/v1/auth/2fa/status",
      cookies,
    });
    const afterBody = statusAfter.body as {
      totp_enabled: boolean;
      recovery_codes_remaining: number;
    };
    assert.equal(afterBody.totp_enabled, true);
    assert.equal(afterBody.recovery_codes_remaining, 10);
  } finally {
    await orm.close();
  }
});

test("login with 2FA enabled: returns MfaChallengeResponse + mfa_token cookie only, NO session cookies; verifyTotp completes the session", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "mfauser", password: "mfauser-password-1" });
    const app = buildApp(orm);
    const initialCookies = await loginOk(app, "mfauser", "mfauser-password-1");
    const { secret } = await enrollAndConfirmTotp(app, initialCookies, "mfauser-password-1");

    const challenge = await login(app, "mfauser", "mfauser-password-1");
    assert.equal(challenge.status, 200);
    const challengeBody = challenge.body as { mfa_required: boolean; methods: string[] };
    assert.equal(challengeBody.mfa_required, true);
    assert.ok(challengeBody.methods.includes("totp"));
    assert.ok(challengeBody.methods.includes("recovery_code"));
    assert.ok(challenge.cookies.mfa_token);
    assert.equal(challenge.cookies.access_token, undefined);
    assert.equal(challenge.cookies.refresh_token, undefined);
    assert.equal(challenge.cookies.device_binding, undefined);

    const verify = await request(app, {
      method: "POST",
      path: "/api/v1/auth/2fa/verify",
      cookies: { mfa_token: challenge.cookies.mfa_token },
      // +30s step -- see totpCodeFor's doc comment: avoids colliding with the step confirmTotp
      // just consumed moments earlier in this same fast test.
      body: { code: totpCodeFor(secret, 30_000) },
    });
    assert.equal(verify.status, 200, JSON.stringify(verify.body));
    assert.ok(verify.cookies.access_token);
    assert.ok(verify.cookies.refresh_token);
    // mfa_token is cleared on success (Set-Cookie with an expiry in the past / empty value).
    assert.equal(verify.cookies.mfa_token, "");

    const me = await request(app, {
      method: "GET",
      path: "/api/v1/auth/me",
      cookies: { access_token: verify.cookies.access_token },
    });
    assert.equal(me.status, 200);
    assert.equal((me.body as { username: string }).username, "mfauser");
  } finally {
    await orm.close();
  }
});

test("verifyTotp: wrong code is rejected without a session; 5 consecutive failures lock the account for a 6th attempt (429)", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "throttleuser", password: "throttleuser-password-1" });
    const app = buildApp(orm);
    const initialCookies = await loginOk(app, "throttleuser", "throttleuser-password-1");
    await enrollAndConfirmTotp(app, initialCookies, "throttleuser-password-1");

    const challenge = await login(app, "throttleuser", "throttleuser-password-1");
    const mfaCookies = { mfa_token: challenge.cookies.mfa_token };

    for (let i = 0; i < 5; i++) {
      const res = await request(app, {
        method: "POST",
        path: "/api/v1/auth/2fa/verify",
        cookies: mfaCookies,
        body: { code: "000000" },
      });
      assert.equal(res.status, 401, `attempt ${i + 1} should be 401, was ${res.status}`);
    }
    const locked = await request(app, {
      method: "POST",
      path: "/api/v1/auth/2fa/verify",
      cookies: mfaCookies,
      body: { code: "000000" },
    });
    assert.equal(locked.status, 429);
  } finally {
    await orm.close();
  }
});

test("verifyTotp: no mfa_token cookie at all is rejected (401) -- there is no passwordless equivalent for TOTP", async () => {
  const orm = await makeOrm();
  try {
    const app = buildApp(orm);
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/auth/2fa/verify",
      body: { code: "000000" },
    });
    assert.equal(res.status, 401);
  } finally {
    await orm.close();
  }
});

test("verifyRecoveryCode: a code from confirmTotp completes the session; the same code cannot be reused", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "recoveryuser", password: "recoveryuser-password-1" });
    const app = buildApp(orm);
    const initialCookies = await loginOk(app, "recoveryuser", "recoveryuser-password-1");
    const { recoveryCodes } = await enrollAndConfirmTotp(app, initialCookies, "recoveryuser-password-1");

    const challenge1 = await login(app, "recoveryuser", "recoveryuser-password-1");
    const verify1 = await request(app, {
      method: "POST",
      path: "/api/v1/auth/2fa/recovery",
      cookies: { mfa_token: challenge1.cookies.mfa_token },
      body: { recovery_code: recoveryCodes[0] },
    });
    assert.equal(verify1.status, 200, JSON.stringify(verify1.body));
    assert.ok(verify1.cookies.access_token);

    const challenge2 = await login(app, "recoveryuser", "recoveryuser-password-1");
    const verify2 = await request(app, {
      method: "POST",
      path: "/api/v1/auth/2fa/recovery",
      cookies: { mfa_token: challenge2.cookies.mfa_token },
      body: { recovery_code: recoveryCodes[0] },
    });
    assert.equal(verify2.status, 401);
  } finally {
    await orm.close();
  }
});

test("disableTotp and regenerateRecoveryCodes are step-up gated; disabling TOTP turns off the login MFA challenge", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "disableuser", password: "disableuser-password-1" });
    const app = buildApp(orm);
    const cookies = await loginOk(app, "disableuser", "disableuser-password-1");
    await enrollAndConfirmTotp(app, cookies, "disableuser-password-1");

    const badRegenerate = await request(app, {
      method: "POST",
      path: "/api/v1/auth/2fa/recovery-codes/regenerate",
      cookies,
      body: { current_password: "wrong" },
    });
    assert.equal(badRegenerate.status, 401);

    const regenerate = await request(app, {
      method: "POST",
      path: "/api/v1/auth/2fa/recovery-codes/regenerate",
      cookies,
      body: { current_password: "disableuser-password-1" },
    });
    assert.equal(regenerate.status, 200);
    assert.equal((regenerate.body as { recovery_codes: string[] }).recovery_codes.length, 10);

    const disable = await request(app, {
      method: "DELETE",
      path: "/api/v1/auth/2fa/totp",
      cookies,
      body: { current_password: "disableuser-password-1" },
    });
    assert.equal(disable.status, 204);

    const loginAfter = await login(app, "disableuser", "disableuser-password-1");
    assert.equal(loginAfter.status, 200);
    assert.ok((loginAfter.body as { access_token?: string }).access_token);
    assert.equal((loginAfter.body as { mfa_required?: boolean }).mfa_required, undefined);
  } finally {
    await orm.close();
  }
});

test("adminResetTwoFactor: superadmin-gated, and turns off the login MFA challenge for the target user", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, {
      username: "admin2fa",
      password: "admin2fa-password-1",
      isSuperadmin: true,
    });
    await makeUser(orm, { username: "target2fa", password: "target2fa-password-1" });
    const app = buildApp(orm);

    const targetCookies = await loginOk(app, "target2fa", "target2fa-password-1");
    await enrollAndConfirmTotp(app, targetCookies, "target2fa-password-1");

    const me = await request(app, { method: "GET", path: "/api/v1/auth/me", cookies: targetCookies });
    const targetUserId = (me.body as { id: string }).id;

    const regularCookies = await loginOk(app, "target2fa", "target2fa-password-1"); // pre-2FA session still works, but new logins now challenge
    void regularCookies;

    const asRegular = await loginOk(app, "admin2fa", "admin2fa-password-1");
    // Confirm gating: a non-superadmin cannot reset someone else's 2FA. (admin2fa IS superadmin
    // here, so instead assert the target itself gets 403 trying to reset another user's -- skip,
    // not modeled; go straight to the superadmin-success path plus a target's own 403 attempt.)
    const targetTriesReset = await request(app, {
      method: "DELETE",
      path: `/api/v1/admin/users/${targetUserId}/2fa`,
      cookies: targetCookies,
    });
    assert.equal(targetTriesReset.status, 403);

    const reset = await request(app, {
      method: "DELETE",
      path: `/api/v1/admin/users/${targetUserId}/2fa`,
      cookies: asRegular,
    });
    assert.equal(reset.status, 204);

    const loginAfterReset = await login(app, "target2fa", "target2fa-password-1");
    assert.equal(loginAfterReset.status, 200);
    assert.equal((loginAfterReset.body as { mfa_required?: boolean }).mfa_required, undefined);
  } finally {
    await orm.close();
  }
});

test("WebAuthn endpoints fail closed (503) when WEBAUTHN_RP_ID/WEBAUTHN_RP_ORIGINS are unset", async () => {
  const originalRpId = process.env.WEBAUTHN_RP_ID;
  const originalOrigins = process.env.WEBAUTHN_RP_ORIGINS;
  delete process.env.WEBAUTHN_RP_ID;
  delete process.env.WEBAUTHN_RP_ORIGINS;
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "webauthnoff", password: "webauthnoff-password-1" });
    const app = buildApp(orm);
    const cookies = await loginOk(app, "webauthnoff", "webauthnoff-password-1");

    const registerOptions = await request(app, {
      method: "POST",
      path: "/api/v1/auth/webauthn/register/options",
      cookies,
      body: { current_password: "webauthnoff-password-1" },
    });
    assert.equal(registerOptions.status, 503);

    const authOptions = await request(app, {
      method: "POST",
      path: "/api/v1/auth/webauthn/authenticate/options",
      body: {},
    });
    assert.equal(authOptions.status, 503);
  } finally {
    await orm.close();
    if (originalRpId === undefined) delete process.env.WEBAUTHN_RP_ID;
    else process.env.WEBAUTHN_RP_ID = originalRpId;
    if (originalOrigins === undefined) delete process.env.WEBAUTHN_RP_ORIGINS;
    else process.env.WEBAUTHN_RP_ORIGINS = originalOrigins;
  }
});

test("WebAuthn register/authenticate options succeed (real, no ceremony needed) once RP env vars are set", async () => {
  const originalRpId = process.env.WEBAUTHN_RP_ID;
  const originalOrigins = process.env.WEBAUTHN_RP_ORIGINS;
  process.env.WEBAUTHN_RP_ID = "example.com";
  process.env.WEBAUTHN_RP_ORIGINS = "https://example.com";
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "webauthnon", password: "webauthnon-password-1" });
    const app = buildApp(orm);
    const cookies = await loginOk(app, "webauthnon", "webauthnon-password-1");

    const registerOptions = await request(app, {
      method: "POST",
      path: "/api/v1/auth/webauthn/register/options",
      cookies,
      body: { current_password: "webauthnon-password-1" },
    });
    assert.equal(registerOptions.status, 200, JSON.stringify(registerOptions.body));
    const regBody = registerOptions.body as { public_key: unknown; challenge_id: string };
    assert.ok(regBody.public_key);
    assert.ok(regBody.challenge_id);

    const authOptions = await request(app, {
      method: "POST",
      path: "/api/v1/auth/webauthn/authenticate/options",
      body: {},
    });
    assert.equal(authOptions.status, 200);
    const authBody = authOptions.body as { public_key: unknown; challenge_id: string };
    assert.ok(authBody.public_key);
    assert.ok(authBody.challenge_id);
  } finally {
    await orm.close();
    if (originalRpId === undefined) delete process.env.WEBAUTHN_RP_ID;
    else process.env.WEBAUTHN_RP_ID = originalRpId;
    if (originalOrigins === undefined) delete process.env.WEBAUTHN_RP_ORIGINS;
    else process.env.WEBAUTHN_RP_ORIGINS = originalOrigins;
  }
});
