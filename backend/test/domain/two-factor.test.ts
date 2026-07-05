import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";

import { MikroORM } from "@mikro-orm/sqlite";
import type { EntityManager } from "@mikro-orm/core";
import { TOTP, Secret } from "otpauth";
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
  VerifiedAuthenticationResponse,
  VerifiedRegistrationResponse,
} from "@simplewebauthn/server";

import { withUserDek } from "../../src/auth/dek.js";
import { ConflictError, createUser } from "../../src/domain/users.js";
import {
  TwoFactorError,
  adminResetTwoFactor,
  assertNotLocked,
  confirmTotp,
  countRemainingRecoveryCodes,
  disableTotp,
  enrollTotp,
  is2faEnabled,
  issueRecoveryCodes,
  recordFactorFailure,
  recordFactorSuccess,
  verifyRecoveryCode,
  verifyTotpCode,
  webauthnAuthenticateOptions,
  webauthnAuthenticateVerify,
  webauthnConfigFromEnv,
  webauthnRegisterOptions,
  webauthnRegisterVerify,
} from "../../src/domain/two-factor.js";
import {
  MfaThrottle,
  RecoveryCode,
  UserTotp,
  WebauthnChallenge,
  WebauthnCredential,
} from "../../src/entities/two-factor.js";
import { User } from "../../src/entities/users.js";

const SECRET_KEY = "test-secret-key-for-domain-two-factor-tests";
const RECOVERY_CODE_SHAPE = /^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/;

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [User, WebauthnCredential, UserTotp, RecoveryCode, WebauthnChallenge, MfaThrottle],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

function generateValidCode(secretBase32: string, timestamp?: number): string {
  return new TOTP({ secret: Secret.fromBase32(secretBase32) }).generate({ timestamp });
}

/** `UserTotp.secret` is `EncryptedTextType` -- every enroll/confirm/verify/disable call below
 *  needs an active per-user DEK context (`auth/dek.ts::withUserDek`), same as any other handler
 *  touching an encrypted column. Local test helper, not a domain-layer concern. */
function dek<T>(em: EntityManager, userId: string, fn: (ownerEm: EntityManager) => Promise<T>): Promise<T> {
  return withUserDek(em, userId, SECRET_KEY, fn);
}

test("is2faEnabled: false with no enrollment; true once TOTP is confirmed", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(em, { username: "u1", password: "correct-password-1" }, SECRET_KEY);
    assert.equal(await is2faEnabled(em, user.id), false);

    const enrolled = await dek(em, user.id, (ownerEm) => enrollTotp(ownerEm, user.id));
    // Pending (unconfirmed) enrollment does NOT gate login.
    assert.equal(await is2faEnabled(em, user.id), false);

    const code = generateValidCode(enrolled.secret);
    await dek(em, user.id, (ownerEm) => confirmTotp(ownerEm, user.id, code));
    assert.equal(await is2faEnabled(em, user.id), true);
  } finally {
    await orm.close();
  }
});

test("is2faEnabled: true from a WebAuthn credential alone, with no TOTP at all", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(em, { username: "u2", password: "correct-password-1" }, SECRET_KEY);
    em.create(WebauthnCredential, {
      user: em.getReference(User, user.id),
      credentialId: "cred-1",
      publicKey: Buffer.from([1, 2, 3]),
      counter: 0,
      backedUp: false,
    });
    await em.flush();
    assert.equal(await is2faEnabled(em, user.id), true);
  } finally {
    await orm.close();
  }
});

test("enrollTotp: re-enrolling before confirmation replaces the pending secret; enrolling after confirmation throws ConflictError", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(em, { username: "u3", password: "correct-password-1" }, SECRET_KEY);
    const first = await dek(em, user.id, (ownerEm) => enrollTotp(ownerEm, user.id));
    const second = await dek(em, user.id, (ownerEm) => enrollTotp(ownerEm, user.id));
    assert.notEqual(first.secret, second.secret);

    await dek(em, user.id, (ownerEm) => confirmTotp(ownerEm, user.id, generateValidCode(second.secret)));
    await assert.rejects(
      () => dek(em, user.id, (ownerEm) => enrollTotp(ownerEm, user.id)),
      ConflictError,
    );
  } finally {
    await orm.close();
  }
});

test("confirmTotp: wrong code is rejected (401) and leaves the enrollment unconfirmed; right code confirms and returns 10 formatted recovery codes", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(em, { username: "u4", password: "correct-password-1" }, SECRET_KEY);
    const enrolled = await dek(em, user.id, (ownerEm) => enrollTotp(ownerEm, user.id));

    await assert.rejects(
      () => dek(em, user.id, (ownerEm) => confirmTotp(ownerEm, user.id, "000000")),
      (err: unknown) => err instanceof TwoFactorError && err.status === 401,
    );
    assert.equal(await is2faEnabled(em, user.id), false);

    const codes = await dek(em, user.id, (ownerEm) =>
      confirmTotp(ownerEm, user.id, generateValidCode(enrolled.secret)),
    );
    assert.equal(codes.length, 10);
    for (const code of codes) {
      assert.match(code, RECOVERY_CODE_SHAPE);
    }
    assert.equal(await is2faEnabled(em, user.id), true);
  } finally {
    await orm.close();
  }
});

test("verifyTotpCode: valid code succeeds once; the SAME code replayed is rejected (anti-replay)", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(em, { username: "u5", password: "correct-password-1" }, SECRET_KEY);
    const enrolled = await dek(em, user.id, (ownerEm) => enrollTotp(ownerEm, user.id));
    // Confirm at a fixed t0, then verify-login at a LATER 30s step (both `now` values threaded
    // explicitly through to `confirmTotp`/`verifyTotpCode`) -- otherwise both codes would
    // legitimately land on the exact same real-wall-clock TOTP step (confirm and this test's
    // first verify run within the same real second), making the "first verify" call itself look
    // like a replay of the step `confirmTotp` already consumed, which isn't what this test means
    // to exercise (that's `enrollTotp`+`confirmTotp`'s own anti-replay behavior, covered by the
    // `confirmTotp` test above).
    const t0 = 1_700_000_000_000;
    const t1 = t0 + 60_000;
    await dek(em, user.id, (ownerEm) =>
      confirmTotp(ownerEm, user.id, generateValidCode(enrolled.secret, t0), t0),
    );

    const code = generateValidCode(enrolled.secret, t1);
    await dek(em, user.id, (ownerEm) => verifyTotpCode(ownerEm, user.id, code, t1));
    await assert.rejects(
      () => dek(em, user.id, (ownerEm) => verifyTotpCode(ownerEm, user.id, code, t1)),
      (err: unknown) => err instanceof TwoFactorError && err.status === 401,
    );
  } finally {
    await orm.close();
  }
});

test("verifyTotpCode: not enrolled at all throws 404", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(em, { username: "u6", password: "correct-password-1" }, SECRET_KEY);
    await assert.rejects(
      () => verifyTotpCode(em, user.id, "123456"),
      (err: unknown) => err instanceof TwoFactorError && err.status === 404,
    );
  } finally {
    await orm.close();
  }
});

test("disableTotp: removes the row (idempotent -- a second call on an already-disabled account does not throw)", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(em, { username: "u7", password: "correct-password-1" }, SECRET_KEY);
    const enrolled = await dek(em, user.id, (ownerEm) => enrollTotp(ownerEm, user.id));
    await dek(em, user.id, (ownerEm) => confirmTotp(ownerEm, user.id, generateValidCode(enrolled.secret)));
    assert.equal(await is2faEnabled(em, user.id), true);

    await dek(em, user.id, (ownerEm) => disableTotp(ownerEm, user.id));
    assert.equal(await is2faEnabled(em, user.id), false);
    await dek(em, user.id, (ownerEm) => disableTotp(ownerEm, user.id)); // no throw
  } finally {
    await orm.close();
  }
});

test("recovery codes: single-use, wrong code rejected, remaining count decrements on use", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(em, { username: "u8", password: "correct-password-1" }, SECRET_KEY);
    const codes = await issueRecoveryCodes(em, user.id);
    assert.equal(await countRemainingRecoveryCodes(em, user.id), 10);

    const used = await verifyRecoveryCode(em, codes[0]!);
    assert.equal(used.id, user.id);
    assert.equal(await countRemainingRecoveryCodes(em, user.id), 9);

    await assert.rejects(
      () => verifyRecoveryCode(em, codes[0]!),
      (err: unknown) => err instanceof TwoFactorError && err.status === 401,
    );
    await assert.rejects(
      () => verifyRecoveryCode(em, "0000-0000-0000-0000"),
      (err: unknown) => err instanceof TwoFactorError && err.status === 401,
    );

    // Formatting is forgiving: dashes stripped, lowercase accepted.
    const secondRaw = codes[1]!.replace(/-/g, "").toLowerCase();
    const usedSecond = await verifyRecoveryCode(em, secondRaw);
    assert.equal(usedSecond.id, user.id);
  } finally {
    await orm.close();
  }
});

test("issueRecoveryCodes: regenerating invalidates every previously-issued code, used or not", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(em, { username: "u9", password: "correct-password-1" }, SECRET_KEY);
    const firstBatch = await issueRecoveryCodes(em, user.id);
    await issueRecoveryCodes(em, user.id);
    await assert.rejects(
      () => verifyRecoveryCode(em, firstBatch[0]!),
      (err: unknown) => err instanceof TwoFactorError && err.status === 401,
    );
  } finally {
    await orm.close();
  }
});

test("mfa throttle: 5 consecutive failures locks for the window; success resets the counter", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(em, { username: "u10", password: "correct-password-1" }, SECRET_KEY);
    await assertNotLocked(em, user.id); // no throw with no throttle row yet

    for (let i = 0; i < 5; i++) {
      await recordFactorFailure(em, user.id);
    }
    await assert.rejects(
      () => assertNotLocked(em, user.id),
      (err: unknown) => err instanceof TwoFactorError && err.status === 429,
    );

    await recordFactorSuccess(em, user.id);
    await assertNotLocked(em, user.id); // no throw after reset
  } finally {
    await orm.close();
  }
});

test("webauthnConfigFromEnv: fails closed when unset, parses comma-separated origins when set", async () => {
  const originalRpId = process.env.WEBAUTHN_RP_ID;
  const originalOrigins = process.env.WEBAUTHN_RP_ORIGINS;
  const originalName = process.env.WEBAUTHN_RP_NAME;
  try {
    delete process.env.WEBAUTHN_RP_ID;
    delete process.env.WEBAUTHN_RP_ORIGINS;
    assert.equal(webauthnConfigFromEnv(), null);

    process.env.WEBAUTHN_RP_ID = "example.com";
    process.env.WEBAUTHN_RP_ORIGINS = "https://example.com, https://app.example.com";
    const config = webauthnConfigFromEnv();
    assert.deepEqual(config, {
      rpId: "example.com",
      rpName: "Manifold",
      origins: ["https://example.com", "https://app.example.com"],
    });
  } finally {
    if (originalRpId === undefined) delete process.env.WEBAUTHN_RP_ID;
    else process.env.WEBAUTHN_RP_ID = originalRpId;
    if (originalOrigins === undefined) delete process.env.WEBAUTHN_RP_ORIGINS;
    else process.env.WEBAUTHN_RP_ORIGINS = originalOrigins;
    if (originalName === undefined) delete process.env.WEBAUTHN_RP_NAME;
    else process.env.WEBAUTHN_RP_NAME = originalName;
  }
});

function fakeRegistrationResponse(id: string): RegistrationResponseJSON {
  return {
    id,
    rawId: id,
    response: {
      clientDataJSON: "fake",
      attestationObject: "fake",
    },
    clientExtensionResults: {},
    type: "public-key",
  };
}

function fakeAuthenticationResponse(id: string): AuthenticationResponseJSON {
  return {
    id,
    rawId: id,
    response: {
      clientDataJSON: "fake",
      authenticatorData: "fake",
      signature: "fake",
    },
    clientExtensionResults: {},
    type: "public-key",
  };
}

const WEBAUTHN_CONFIG = { rpId: "example.com", rpName: "Manifold", origins: ["https://example.com"] };

test("webauthn register+authenticate round trip: challenge is single-use, credential is persisted and its counter updates on successful authentication", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(em, { username: "u11", password: "correct-password-1" }, SECRET_KEY);

    const regOptions = await webauthnRegisterOptions(em, user, WEBAUTHN_CONFIG);
    const fakeVerifyRegistration = async (): Promise<VerifiedRegistrationResponse> => ({
      verified: true,
      registrationInfo: {
        fmt: "none",
        aaguid: "00000000-0000-0000-0000-000000000000",
        credential: { id: "cred-abc", publicKey: new Uint8Array([1, 2, 3]), counter: 0 },
        credentialType: "public-key",
        attestationObject: new Uint8Array(),
        userVerified: true,
        credentialDeviceType: "singleDevice",
        credentialBackedUp: false,
        origin: "https://example.com",
      },
    });

    const created = await webauthnRegisterVerify(
      em,
      user,
      WEBAUTHN_CONFIG,
      { challengeId: regOptions.challengeId, credential: fakeRegistrationResponse("cred-abc") },
      fakeVerifyRegistration,
    );
    assert.equal(created.credentialId, "cred-abc");
    assert.equal(created.counter, 0);

    // Single-use: the same challengeId cannot be consumed a second time.
    await assert.rejects(
      () =>
        webauthnRegisterVerify(
          em,
          user,
          WEBAUTHN_CONFIG,
          { challengeId: regOptions.challengeId, credential: fakeRegistrationResponse("cred-abc") },
          fakeVerifyRegistration,
        ),
      (err: unknown) => err instanceof TwoFactorError && err.status === 400,
    );

    const authOptions = await webauthnAuthenticateOptions(em, WEBAUTHN_CONFIG, user.id);
    const fakeVerifyAuthentication = async (): Promise<VerifiedAuthenticationResponse> => ({
      verified: true,
      authenticationInfo: {
        credentialID: "cred-abc",
        newCounter: 1,
        userVerified: true,
        credentialDeviceType: "singleDevice",
        credentialBackedUp: false,
        origin: "https://example.com",
        rpID: "example.com",
      },
    });

    const authenticated = await webauthnAuthenticateVerify(
      em,
      WEBAUTHN_CONFIG,
      { challengeId: authOptions.challengeId, credential: fakeAuthenticationResponse("cred-abc") },
      user.id,
      fakeVerifyAuthentication,
    );
    assert.equal(authenticated.id, user.id);

    const refreshed = await em.fork().findOne(WebauthnCredential, { credentialId: "cred-abc" });
    assert.equal(refreshed?.counter, 1);
    assert.ok(refreshed?.lastUsedAt);
  } finally {
    await orm.close();
  }
});

test("webauthn authenticate: a 2nd-factor challenge issued for one user cannot be consumed under a different user's mfa context", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const userA = await createUser(em, { username: "u12a", password: "correct-password-1" }, SECRET_KEY);
    const userB = await createUser(em, { username: "u12b", password: "correct-password-1" }, SECRET_KEY);

    const authOptionsForA = await webauthnAuthenticateOptions(em, WEBAUTHN_CONFIG, userA.id);
    await assert.rejects(
      () =>
        webauthnAuthenticateVerify(
          em,
          WEBAUTHN_CONFIG,
          { challengeId: authOptionsForA.challengeId, credential: fakeAuthenticationResponse("irrelevant") },
          userB.id,
          async () => {
            throw new Error("verifyFn should never be reached -- challenge ownership check must fail first");
          },
        ),
      (err: unknown) => err instanceof TwoFactorError && err.status === 400,
    );
  } finally {
    await orm.close();
  }
});

test("adminResetTwoFactor: deletes all 5 row types for the user and is idempotent", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(em, { username: "u13", password: "correct-password-1" }, SECRET_KEY);
    const enrolled = await dek(em, user.id, (ownerEm) => enrollTotp(ownerEm, user.id));
    await dek(em, user.id, (ownerEm) => confirmTotp(ownerEm, user.id, generateValidCode(enrolled.secret)));
    em.create(WebauthnCredential, {
      user: em.getReference(User, user.id),
      credentialId: "cred-reset",
      publicKey: Buffer.from([1]),
      counter: 0,
      backedUp: false,
    });
    await recordFactorFailure(em, user.id);
    await webauthnAuthenticateOptions(em, WEBAUTHN_CONFIG, user.id); // leaves a challenge row
    await em.flush();

    await dek(em, user.id, (ownerEm) => adminResetTwoFactor(ownerEm, user.id));
    assert.equal(await is2faEnabled(em, user.id), false);
    assert.equal(await em.count(UserTotp, { user: user.id }), 0);
    assert.equal(await em.count(WebauthnCredential, { user: user.id }), 0);
    assert.equal(await em.count(RecoveryCode, { user: user.id }), 0);
    assert.equal(await em.count(WebauthnChallenge, { user: user.id }), 0);
    assert.equal(await em.count(MfaThrottle, { user: user.id }), 0);

    await dek(em, user.id, (ownerEm) => adminResetTwoFactor(ownerEm, user.id)); // no throw
  } finally {
    await orm.close();
  }
});
