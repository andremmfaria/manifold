/**
 * Phase I.4 (`.plans/redesign/passkeys-2fa-design.md`, thinker-authored design, APPROVED):
 * business logic for TOTP, recovery codes, WebAuthn/passkeys, and the shared MFA-failure
 * throttle. No Python equivalent exists anywhere in this port -- this is entirely net-new.
 *
 * Layering note: this module owns everything that touches the 5 new entities
 * (`entities/two-factor.ts`) directly. `handlers/auth.ts`/`handlers/two-factor.ts` own HTTP
 * concerns only (cookies, status codes, step-up-password checks against `req.authUser`) and call
 * into here, same "no inline business logic in handlers" rule the rest of this port follows.
 */
import { randomBytes } from "node:crypto";
import type { EntityManager } from "@mikro-orm/core";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransportFuture,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
  WebAuthnCredential as SimpleWebauthnCredential,
} from "@simplewebauthn/server";
import { HOTP, Secret, TOTP } from "otpauth";

import { hashToken } from "../auth/session.js";
import { ConflictError } from "./users.js";
import {
  MfaThrottle,
  RecoveryCode,
  UserTotp,
  WebauthnChallenge,
  WebauthnCredential,
} from "../entities/two-factor.js";
import { User } from "../entities/users.js";

// Silence "unused import" for HOTP -- kept only to document that this module deliberately uses
// TOTP, not HOTP (otpauth exports both from the same package); no functional use.
void HOTP;

/** Generic 2FA-flow error carrying its own `{status, code}`, same local-class convention as
 *  `handlers/users.ts::UsersHandlerError` -- there are too many distinct 2FA-specific failure
 *  codes to justify one `DOMAIN_ERROR_STATUS` entry each in `app.ts`. */
export class TwoFactorError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = "TwoFactorError";
    this.status = status;
    this.code = code;
  }
}

const TOTP_ISSUER = "Manifold";
const TOTP_WINDOW = 1;
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_CODE_BYTES = 10; // 80 bits, MANDATORY per the design doc (hashing-not-encryption depends on it).
const CHALLENGE_TTL_MS = 5 * 60_000;
const THROTTLE_MAX_FAILURES = 5;
const THROTTLE_LOCK_MINUTES = 15;

// ---------------------------------------------------------------------------------------------
// is2faEnabled -- DEK-free by construction (§2: "counts are cheap vs argon2 on login path").
// ---------------------------------------------------------------------------------------------

export async function is2faEnabled(em: EntityManager, userId: string): Promise<boolean> {
  // `em.count` (not `em.findOne`) is load-bearing, not a micro-optimization: `findOne` would
  // HYDRATE the row, which decrypts `UserTotp.secret` (`EncryptedTextType`) as a side effect of
  // fetching ANY column on that row -- silently requiring an active DEK context just to check a
  // boolean, contradicting this function's own "DEK-free" design property (§2/§6). A `count`
  // query never hydrates entities at all, so no decryption happens. Caught by this module's own
  // test: `is2faEnabled` failed with `NoEncryptionContextError` under the original `findOne`
  // version, called from a context (e.g. this same function's OWN later calls, or a future
  // caller that doesn't already have a DEK context open) with none active.
  const confirmedCount = await em.count(UserTotp, { user: userId, confirmedAt: { $ne: null } });
  if (confirmedCount > 0) {
    return true;
  }
  const credCount = await em.count(WebauthnCredential, { user: userId });
  return credCount > 0;
}

// ---------------------------------------------------------------------------------------------
// TOTP
// ---------------------------------------------------------------------------------------------

function totpInstance(secretBase32: string): TOTP {
  return new TOTP({
    issuer: TOTP_ISSUER,
    label: "Manifold",
    secret: Secret.fromBase32(secretBase32),
  });
}

export interface EnrollTotpResult {
  secret: string;
  otpauthUri: string;
}

/** Throws `ConflictError` (409, reused from `domain/users.ts` -- already `app.ts`-mapped) if TOTP
 *  is already confirmed for this user, per the design doc's explicit "409 if confirmed" rule.
 *  Re-enrolling BEFORE confirmation is allowed (replaces the pending secret in place) -- there is
 *  no reason to force a user who fumbled their authenticator-app setup to contact support. */
export async function enrollTotp(em: EntityManager, userId: string): Promise<EnrollTotpResult> {
  const existing = await em.findOne(UserTotp, { user: userId });
  if (existing?.confirmedAt != null) {
    throw new ConflictError("totp_already_confirmed");
  }
  const secretBase32 = new Secret({ size: 20 }).base32;
  const user = em.getReference(User, userId);
  if (existing !== null) {
    existing.secret = secretBase32;
    existing.lastUsedStep = null;
  } else {
    em.create(UserTotp, { user, secret: secretBase32, confirmedAt: null, lastUsedStep: null });
  }
  await em.flush();
  return { secret: secretBase32, otpauthUri: totpInstance(secretBase32).toString() };
}

/**
 * Validates `code` against the pending (unconfirmed) secret; on success, confirms it AND issues
 * a fresh set of recovery codes in the same call (per §4: `confirmTotp (→ RecoveryCodesResponse,
 * shown ONCE)`) -- TOTP confirmation is the one moment a user is guaranteed to be mid-setup and
 * paying attention, the natural point to hand over the one-time-visible recovery codes.
 */
export async function confirmTotp(
  em: EntityManager,
  userId: string,
  code: string,
  // Defaults to real time -- overridable only so tests can exercise adjacent TOTP steps
  // deterministically instead of sleeping 30s real-time between "confirm" and "next login".
  // Same injectable-seam pattern as the WebAuthn `verifyFn` params below.
  now: number = Date.now(),
): Promise<string[]> {
  const totp = await em.findOne(UserTotp, { user: userId });
  if (totp === null || totp.confirmedAt != null) {
    throw new TwoFactorError(404, "totp_not_pending");
  }
  const instance = totpInstance(totp.secret);
  const delta = instance.validate({ token: code, timestamp: now, window: TOTP_WINDOW });
  if (delta === null) {
    throw new TwoFactorError(401, "invalid_totp_code");
  }
  const step = instance.counter({ timestamp: now }) + delta;
  totp.confirmedAt = new Date();
  totp.lastUsedStep = step;
  await em.flush();
  return issueRecoveryCodes(em, userId);
}

/** Step-up gated at the handler layer (`current_password` check) -- deletes the TOTP row
 *  unconditionally (idempotent: no error if none exists). Recovery codes are deliberately left
 *  untouched here -- they are a fallback for ANY confirmed 2FA method on the account, not
 *  TOTP-specific, so disabling TOTP alone should not silently invalidate them; a user who also
 *  has WebAuthn credentials still needs a working recovery path. */
export async function disableTotp(em: EntityManager, userId: string): Promise<void> {
  const totp = await em.findOne(UserTotp, { user: userId });
  if (totp !== null) {
    em.remove(totp);
    await em.flush();
  }
}

/** Verifies a login-time TOTP code against the CONFIRMED secret. Rejects a step at-or-before
 *  `lastUsedStep` even if otherwise valid -- the anti-replay guard the design doc calls for
 *  (defeats an attacker who captured one code in transit before the legitimate request lands). */
export async function verifyTotpCode(
  em: EntityManager,
  userId: string,
  code: string,
  now: number = Date.now(),
): Promise<void> {
  const totp = await em.findOne(UserTotp, { user: userId });
  if (totp === null || totp.confirmedAt == null) {
    throw new TwoFactorError(404, "totp_not_enabled");
  }
  const instance = totpInstance(totp.secret);
  const delta = instance.validate({ token: code, timestamp: now, window: TOTP_WINDOW });
  if (delta === null) {
    throw new TwoFactorError(401, "invalid_totp_code");
  }
  const step = instance.counter({ timestamp: now }) + delta;
  if (totp.lastUsedStep != null && step <= totp.lastUsedStep) {
    throw new TwoFactorError(401, "invalid_totp_code");
  }
  totp.lastUsedStep = step;
  await em.flush();
}

// ---------------------------------------------------------------------------------------------
// Recovery codes
// ---------------------------------------------------------------------------------------------

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Minimal RFC 4648 base32 encoder (no padding -- 80 bits encodes to exactly 16 chars with no
 *  remainder, so padding never applies here). No external dependency: `otpauth`'s own base32
 *  codec is for TOTP secrets, not exported for general use, and pulling in a whole extra package
 *  for one well-known, easily-verified 15-line algorithm isn't warranted. */
function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

/** Formatting deviation from the design doc's illustrative `xxxxx-xxxxx` shape, flagged: 80 bits
 *  base32-encodes to 16 characters, which doesn't split evenly into two 5-char halves. Grouped
 *  into four 4-char blocks instead (`XXXX-XXXX-XXXX-XXXX`) -- a common, readable backup-code
 *  shape (GitHub/Google-style) that preserves the doc's MANDATORY 80-bit entropy floor; only the
 *  cosmetic grouping differs from the doc's shorthand example. */
function formatRecoveryCode(raw: string): string {
  const groups = [raw.slice(0, 4), raw.slice(4, 8), raw.slice(8, 12), raw.slice(12, 16)];
  return groups.join("-");
}

/** Strips display formatting (dashes, whitespace) and uppercases before hashing -- a user may
 *  paste a code with or without dashes, or in lowercase from a screenshot OCR/manual retype. */
function normalizeRecoveryCode(input: string): string {
  return input.replace(/[\s-]/g, "").toUpperCase();
}

/** Replaces ALL of a user's recovery codes with a fresh set of `RECOVERY_CODE_COUNT` -- used by
 *  both `confirmTotp` (first issuance) and the standalone `regenerateRecoveryCodes` operation.
 *  Old codes (used or not) are deleted, not just the unused ones -- "regenerate" means "start
 *  over", matching the common TOTP-app convention this doc's §1 cites. */
export async function issueRecoveryCodes(em: EntityManager, userId: string): Promise<string[]> {
  const existing = await em.find(RecoveryCode, { user: userId });
  for (const code of existing) {
    em.remove(code);
  }
  const user = em.getReference(User, userId);
  const rawCodes: string[] = [];
  for (let i = 0; i < RECOVERY_CODE_COUNT; i++) {
    const raw = base32Encode(randomBytes(RECOVERY_CODE_BYTES));
    rawCodes.push(formatRecoveryCode(raw));
    em.create(RecoveryCode, { user, codeHash: hashToken(normalizeRecoveryCode(raw)), usedAt: null });
  }
  await em.flush();
  return rawCodes;
}

export async function countRemainingRecoveryCodes(
  em: EntityManager,
  userId: string,
): Promise<number> {
  return em.count(RecoveryCode, { user: userId, usedAt: null });
}

/** DEK-free lookup by design (§2/§3): recovery-code login happens before any user is known, only
 *  a code -- the hash match is the ONLY way to resolve a user at this point, same as
 *  `RefreshToken.tokenHash`/`UserInvite.tokenHash`. Single-use: marks `usedAt` on success. */
export async function verifyRecoveryCode(em: EntityManager, rawCode: string): Promise<User> {
  const codeHash = hashToken(normalizeRecoveryCode(rawCode));
  const row = await em.findOne(RecoveryCode, { codeHash, usedAt: null }, { populate: ["user"] });
  if (row === null) {
    throw new TwoFactorError(401, "invalid_recovery_code");
  }
  row.usedAt = new Date();
  await em.flush();
  return row.user;
}

// ---------------------------------------------------------------------------------------------
// Shared MFA-failure throttle (§3: "5 consecutive factor failures -> 15-min lock, shared
// counter TOTP+recovery+webauthn").
// ---------------------------------------------------------------------------------------------

export async function assertNotLocked(em: EntityManager, userId: string): Promise<void> {
  const throttle = await em.findOne(MfaThrottle, { user: userId });
  if (throttle?.lockedUntil != null && throttle.lockedUntil.getTime() > Date.now()) {
    throw new TwoFactorError(429, "mfa_locked");
  }
}

export async function recordFactorFailure(em: EntityManager, userId: string): Promise<void> {
  let throttle = await em.findOne(MfaThrottle, { user: userId });
  if (throttle === null) {
    throttle = em.create(MfaThrottle, {
      user: em.getReference(User, userId),
      failedCount: 0,
      lockedUntil: null,
    });
  }
  throttle.failedCount += 1;
  if (throttle.failedCount >= THROTTLE_MAX_FAILURES) {
    throttle.lockedUntil = new Date(Date.now() + THROTTLE_LOCK_MINUTES * 60_000);
    throttle.failedCount = 0;
  }
  await em.flush();
}

export async function recordFactorSuccess(em: EntityManager, userId: string): Promise<void> {
  const throttle = await em.findOne(MfaThrottle, { user: userId });
  if (throttle !== null && (throttle.failedCount > 0 || throttle.lockedUntil != null)) {
    throttle.failedCount = 0;
    throttle.lockedUntil = null;
    await em.flush();
  }
}

// ---------------------------------------------------------------------------------------------
// WebAuthn / passkeys
// ---------------------------------------------------------------------------------------------

export interface WebauthnConfig {
  rpId: string;
  rpName: string;
  origins: string[];
}

/** Fail-closed per §6: an unset `WEBAUTHN_RP_ID` (or empty `WEBAUTHN_RP_ORIGINS`) disables
 *  WebAuthn entirely -- callers 503 rather than derive a default from the request `Host` header
 *  (deriving `rpId` from an attacker-controlled `Host` would let a request choose its own trust
 *  anchor, defeating WebAuthn's origin binding). TOTP/recovery codes need none of this and work
 *  with zero config, per the same section. */
export function webauthnConfigFromEnv(): WebauthnConfig | null {
  const rpId = process.env.WEBAUTHN_RP_ID;
  const originsRaw = process.env.WEBAUTHN_RP_ORIGINS;
  if (!rpId || !originsRaw) {
    return null;
  }
  const origins = originsRaw
    .split(",")
    .map((o) => o.trim())
    .filter((o) => o.length > 0);
  if (origins.length === 0) {
    return null;
  }
  return { rpId, rpName: process.env.WEBAUTHN_RP_NAME ?? TOTP_ISSUER, origins };
}

async function persistChallenge(
  em: EntityManager,
  userId: string | null,
  ceremony: "registration" | "authentication",
  challenge: string,
): Promise<string> {
  const row = em.create(WebauthnChallenge, {
    user: userId !== null ? em.getReference(User, userId) : null,
    ceremony,
    challenge,
    expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
  });
  await em.flush();
  return row.id;
}

/** Consumes (deletes) a challenge row matching `challengeId`/`ceremony`/expected owner (`null` =
 *  the passwordless/discoverable case, any other value = that specific user's 2nd-factor or
 *  registration ceremony) -- single-use by construction (§2: deleted on consume, not marked
 *  used-and-kept). Throws on any mismatch (wrong ceremony, wrong owner, expired, unknown id)
 *  rather than distinguishing the reason, so a caller can't probe which part was wrong. */
async function consumeChallenge(
  em: EntityManager,
  challengeId: string,
  ceremony: "registration" | "authentication",
  expectedUserId: string | null,
): Promise<string> {
  const row = await em.findOne(WebauthnChallenge, { id: challengeId });
  if (row === null) {
    throw new TwoFactorError(400, "invalid_challenge");
  }
  em.remove(row);
  await em.flush();
  const rowUserId = row.user?.id ?? null;
  if (
    row.ceremony !== ceremony ||
    rowUserId !== expectedUserId ||
    row.expiresAt.getTime() < Date.now()
  ) {
    throw new TwoFactorError(400, "invalid_challenge");
  }
  return row.challenge;
}

function transportsOf(cred: WebauthnCredential): AuthenticatorTransportFuture[] {
  return (cred.transports as AuthenticatorTransportFuture[] | null | undefined) ?? [];
}

export interface WebauthnOptionsResult {
  publicKey: PublicKeyCredentialCreationOptionsJSON | PublicKeyCredentialRequestOptionsJSON;
  challengeId: string;
}

/** Step-up gated at the handler layer (current_password already verified before this is called).
 *  `excludeCredentials` prevents re-registering the same physical authenticator twice. */
export async function webauthnRegisterOptions(
  em: EntityManager,
  user: User,
  config: WebauthnConfig,
): Promise<WebauthnOptionsResult> {
  const existing = await em.find(WebauthnCredential, { user: user.id });
  const options = await generateRegistrationOptions({
    rpName: config.rpName,
    rpID: config.rpId,
    userName: user.username,
    userID: new TextEncoder().encode(user.id),
    userDisplayName: [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username,
    attestationType: "none",
    excludeCredentials: existing.map((c) => ({
      id: c.credentialId,
      transports: transportsOf(c),
    })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
  });
  const challengeId = await persistChallenge(em, user.id, "registration", options.challenge);
  return { publicKey: options, challengeId };
}

export interface WebauthnRegisterVerifyInput {
  challengeId: string;
  credential: RegistrationResponseJSON;
  label?: string;
}

export async function webauthnRegisterVerify(
  em: EntityManager,
  user: User,
  config: WebauthnConfig,
  input: WebauthnRegisterVerifyInput,
  // Injectable, defaulting to the real library call -- the one seam in this file that needs it:
  // a genuine `verified: true` result can only come from a real signed attestation object from
  // an actual authenticator, which no unit test can fabricate. Tests inject a fake here to
  // exercise the domain-layer wiring (challenge consumption, credential persistence, ownership)
  // without needing a real WebAuthn ceremony -- a plain default-parameter seam, not a mocking
  // framework, consistent with this codebase's existing constructor-injection conventions
  // (`HandlerDeps`, `JobsClient`).
  verifyFn: typeof verifyRegistrationResponse = verifyRegistrationResponse,
): Promise<WebauthnCredential> {
  const expectedChallenge = await consumeChallenge(em, input.challengeId, "registration", user.id);
  const result = await verifyFn({
    response: input.credential,
    expectedChallenge,
    expectedOrigin: config.origins,
    expectedRPID: config.rpId,
  });
  if (!result.verified || !result.registrationInfo) {
    throw new TwoFactorError(401, "webauthn_verification_failed");
  }
  const { registrationInfo } = result;
  const row = em.create(WebauthnCredential, {
    user: em.getReference(User, user.id),
    credentialId: registrationInfo.credential.id,
    publicKey: Buffer.from(registrationInfo.credential.publicKey),
    counter: registrationInfo.credential.counter,
    transports: input.credential.response.transports ?? null,
    aaguid: registrationInfo.aaguid ?? null,
    backedUp: registrationInfo.credentialBackedUp,
    deviceType: registrationInfo.credentialDeviceType,
    label: input.label ?? null,
  });
  await em.flush();
  return row;
}

/**
 * §3: "with mfa_token = 2nd factor (allowCredentials = user's); without = passwordless
 * discoverable, userVerification:'required'". `mfaUserId` non-null selects the 2nd-factor branch
 * (`userVerification: 'discouraged'`, per `@simplewebauthn/server`'s own documented recommendation
 * for 2FA flows -- the password already proved knowledge, so forcing UV again is redundant
 * friction, not a security requirement the design doc mandates either way). A `null` `mfaUserId`
 * with a `username` hint still uses `'required'` (orchestrator-approved §8.1 default) -- the
 * username only narrows `allowCredentials` for non-resident-key hardware, it does not relax the
 * verification requirement. An unresolvable username is treated EXACTLY like no username at all
 * (generic discoverable options, `user: null` challenge) -- enumeration-safe per §3.
 */
export async function webauthnAuthenticateOptions(
  em: EntityManager,
  config: WebauthnConfig,
  mfaUserId: string | null,
  username?: string,
): Promise<WebauthnOptionsResult> {
  if (mfaUserId !== null) {
    const creds = await em.find(WebauthnCredential, { user: mfaUserId });
    const options = await generateAuthenticationOptions({
      rpID: config.rpId,
      allowCredentials: creds.map((c) => ({ id: c.credentialId, transports: transportsOf(c) })),
      userVerification: "discouraged",
    });
    const challengeId = await persistChallenge(em, mfaUserId, "authentication", options.challenge);
    return { publicKey: options, challengeId };
  }

  const user = username ? await em.findOne(User, { username }) : null;
  const creds = user !== null && user.isActive ? await em.find(WebauthnCredential, { user: user.id }) : [];
  const options = await generateAuthenticationOptions({
    rpID: config.rpId,
    allowCredentials: creds.length > 0 ? creds.map((c) => ({ id: c.credentialId, transports: transportsOf(c) })) : undefined,
    userVerification: "required",
  });
  const challengeId = await persistChallenge(em, null, "authentication", options.challenge);
  return { publicKey: options, challengeId };
}

export interface WebauthnAuthenticateVerifyInput {
  challengeId: string;
  credential: AuthenticationResponseJSON;
}

/** Returns the authenticated `User` on success. `mfaUserId` non-null enforces the challenge row
 *  belongs to that SAME user (defense in depth on top of the credential-ownership check below --
 *  a 2nd-factor ceremony must resolve to the user who already passed the password step, never a
 *  different account). `mfaUserId === null` is the passwordless path: the challenge row must be
 *  the anonymous (`user: null`) kind, and the authenticated user is resolved purely from WHICH
 *  credential the assertion's `id` matches (`credentialId` is globally unique by construction --
 *  the DB `unique` constraint on that column enforces it), never guessed from a hint. */
export async function webauthnAuthenticateVerify(
  em: EntityManager,
  config: WebauthnConfig,
  input: WebauthnAuthenticateVerifyInput,
  mfaUserId: string | null,
  // Same injectable seam as `webauthnRegisterVerify`, same rationale.
  verifyFn: typeof verifyAuthenticationResponse = verifyAuthenticationResponse,
): Promise<User> {
  const expectedChallenge = await consumeChallenge(
    em,
    input.challengeId,
    "authentication",
    mfaUserId,
  );
  const stored = await em.findOne(
    WebauthnCredential,
    { credentialId: input.credential.id },
    { populate: ["user"] },
  );
  if (stored === null || (mfaUserId !== null && stored.user.id !== mfaUserId)) {
    throw new TwoFactorError(401, "webauthn_verification_failed");
  }
  const credentialForVerify: SimpleWebauthnCredential = {
    id: stored.credentialId,
    publicKey: new Uint8Array(stored.publicKey),
    counter: stored.counter,
    transports: transportsOf(stored),
  };
  const result = await verifyFn({
    response: input.credential,
    expectedChallenge,
    expectedOrigin: config.origins,
    expectedRPID: config.rpId,
    credential: credentialForVerify,
  });
  if (!result.verified) {
    throw new TwoFactorError(401, "webauthn_verification_failed");
  }
  stored.counter = result.authenticationInfo.newCounter;
  stored.lastUsedAt = new Date();
  stored.backedUp = result.authenticationInfo.credentialBackedUp;
  await em.flush();
  return stored.user;
}

export async function listWebauthnCredentials(
  em: EntityManager,
  userId: string,
): Promise<WebauthnCredential[]> {
  return em.find(WebauthnCredential, { user: userId }, { orderBy: { createdAt: "desc" } });
}

/** Ownership-checked delete -- a caller can only delete their OWN credential; a mismatched or
 *  unknown id is treated as not-found (never a bare 403, matching this port's established
 *  "never confirm existence of someone else's resource" convention, see `auth/errors.ts::
 *  OutOfScopeError`'s own doc comment -- reused directly by the handler, not duplicated here). */
export async function deleteWebauthnCredential(
  em: EntityManager,
  userId: string,
  credentialRowId: string,
): Promise<WebauthnCredential | null> {
  const row = await em.findOne(WebauthnCredential, { id: credentialRowId });
  if (row === null || row.user.id !== userId) {
    return null;
  }
  em.remove(row);
  await em.flush();
  return row;
}

// ---------------------------------------------------------------------------------------------
// Admin reset (§3: "DELETE /admin/users/{user_id}/2fa ... deletes all 5 row types for user
// (DEK-free deletes; superadmin never reads secrets). Idempotent.")
// ---------------------------------------------------------------------------------------------

export async function adminResetTwoFactor(em: EntityManager, userId: string): Promise<void> {
  // `nativeDelete` issues a raw SQL DELETE with no entity hydration at all -- load-bearing, not a
  // micro-optimization: a `find`/`findOne`+`remove` version (the original draft of this function)
  // HYDRATES the row first, which decrypts `UserTotp.secret`/`WebauthnCredential.label`
  // (`EncryptedTextType`) as a side effect of loading ANY column -- under whatever DEK context
  // happens to be ambient at the call site (the superadmin's own, per `middleware/auth.ts`, NOT
  // the target user's). That throws `Unsupported state or unable to authenticate data` (AES-GCM
  // auth-tag mismatch decrypting under the wrong key) rather than silently succeeding -- caught by
  // this module's own handler-level test calling this as a superadmin against a different user's
  // enrolled TOTP. `nativeDelete` never decrypts anything, which is also a STRONGER match for the
  // design doc's "DEK-free deletes; superadmin never reads secrets" requirement than decrypt-then-
  // discard ever was.
  await em.nativeDelete(UserTotp, { user: userId });
  await em.nativeDelete(WebauthnCredential, { user: userId });
  await em.nativeDelete(RecoveryCode, { user: userId });
  await em.nativeDelete(WebauthnChallenge, { user: userId });
  await em.nativeDelete(MfaThrottle, { user: userId });
}
