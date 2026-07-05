/**
 * Phase I.4 (`.plans/redesign/passkeys-2fa-design.md`, thinker-authored design, APPROVED): HTTP
 * handler layer for the `TwoFactor` contract interface (13 operations), no Python equivalent.
 * Thin plumbing only, per this port's own rule -- all business logic lives in
 * `domain/two-factor.ts`; this module owns request/response shaping, cookie IO, and the
 * step-up-password re-check (a handler-layer concern: it reads `req.authUser`/`req.body`, neither
 * of which the domain layer touches elsewhere).
 *
 * Public (4, run BEFORE the auth middleware chain -- see `middleware/auth.ts`'s `PUBLIC_ROUTES`,
 * extended for these): `verifyTotp`, `verifyRecoveryCode`, `webauthnAuthenticateOptions`,
 * `webauthnAuthenticateVerify`. These fork their own EM (`deps.forkEm()`), same convention as
 * `handlers/auth.ts`'s `login`/`refresh`.
 *
 * Authenticated (9): everything else. These read `req.authEm`/`req.authUser` (populated by
 * `middleware/auth.ts`'s chain, which ALSO opens that user's own DEK context for the lifetime of
 * the request) -- so `enrollTotp`/`confirmTotp`/`disableTotp`/`webauthnRegister*` need no explicit
 * `withUserDek` wrapping here, unlike the 2 public TOTP/recovery verify handlers below, which run
 * before that middleware and must open the target user's DEK context themselves once the
 * `mfa_token` cookie identifies who they are.
 */
import type { RequestHandler } from "express";

import { AuthError } from "../auth/errors.js";
import { verifyMfaToken } from "../auth/jwt.js";
import { withUserDek } from "../auth/dek.js";
import { issueSession } from "../auth/issue-session.js";
import { mfaTokenSigningKey } from "../crypto/encryption.js";
import { verifyPassword } from "../domain/users.js";
import { recordAuditEvent } from "../domain/audit-log.js";
import {
  TwoFactorError,
  assertNotLocked,
  confirmTotp as confirmTotpDomain,
  countRemainingRecoveryCodes,
  disableTotp as disableTotpDomain,
  enrollTotp as enrollTotpDomain,
  issueRecoveryCodes,
  recordFactorFailure,
  recordFactorSuccess,
  verifyRecoveryCode as verifyRecoveryCodeDomain,
  verifyTotpCode,
  webauthnAuthenticateOptions as webauthnAuthenticateOptionsDomain,
  webauthnAuthenticateVerify as webauthnAuthenticateVerifyDomain,
  webauthnConfigFromEnv,
  webauthnRegisterOptions as webauthnRegisterOptionsDomain,
  webauthnRegisterVerify as webauthnRegisterVerifyDomain,
  listWebauthnCredentials as listWebauthnCredentialsDomain,
  deleteWebauthnCredential as deleteWebauthnCredentialDomain,
  type WebauthnConfig,
} from "../domain/two-factor.js";
import { UserTotp, WebauthnCredential, type WebauthnCredential as WebauthnCredentialEntity } from "../entities/two-factor.js";
import { User } from "../entities/users.js";
import { MFA_COOKIE_NAME, readRawCookie } from "./auth.js";
import { route, type HandlerRoute } from "./route-types.js";
import type { AuthHandlerDeps } from "./auth.js";

/** Resolves the `mfa_token` cookie to a user id, or `null` if absent/invalid/expired -- the
 *  OPTIONAL form, used by the WebAuthn authenticate endpoints where both the 2nd-factor path
 *  (cookie present) and the passwordless path (cookie absent) are valid. Never throws. */
async function readMfaUserId(req: Parameters<RequestHandler>[0], mfaKey: Buffer): Promise<string | null> {
  const raw = readRawCookie(req, MFA_COOKIE_NAME);
  if (raw === null) {
    return null;
  }
  try {
    const claims = await verifyMfaToken(raw, mfaKey);
    return claims.sub;
  } catch {
    return null;
  }
}

/** The REQUIRED form -- `verifyTotp`/`verifyRecoveryCode` have no passwordless equivalent; a
 *  missing/invalid `mfa_token` there means the caller never completed the password step at all. */
async function requireMfaUserId(req: Parameters<RequestHandler>[0], mfaKey: Buffer): Promise<string> {
  const userId = await readMfaUserId(req, mfaKey);
  if (userId === null) {
    throw new AuthError("mfa_token_required");
  }
  return userId;
}

function requireWebauthnConfig(): WebauthnConfig {
  const config = webauthnConfigFromEnv();
  if (config === null) {
    throw new TwoFactorError(503, "webauthn_not_configured");
  }
  return config;
}

/** Step-up gate shared by every 2FA-management operation that changes what can authenticate the
 *  account going forward (enroll/disable TOTP, register a passkey, regenerate recovery codes) --
 *  re-proves the current password even though the caller already holds a valid session. */
async function requireStepUp(
  user: { passwordHash: string },
  body: { current_password: string },
): Promise<void> {
  if (!(await verifyPassword(body.current_password, user.passwordHash))) {
    throw new AuthError("invalid_credentials");
  }
}

function serializeCredential(cred: WebauthnCredentialEntity) {
  return {
    id: cred.id,
    label: cred.label ?? undefined,
    device_type: cred.deviceType ?? undefined,
    backed_up: cred.backedUp,
    created_at: cred.createdAt.toISOString(),
    last_used_at: cred.lastUsedAt?.toISOString(),
  };
}

export function createTwoFactorHandlers(deps: AuthHandlerDeps): { routes: HandlerRoute[] } {
  const { forkEm, secretKey, appEnv } = deps;
  const mfaKey = mfaTokenSigningKey(secretKey);

  const getTwoFactorStatus: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const user = req.authUser!;
      const totpEnabled =
        (await em.count(UserTotp, { user: user.id, confirmedAt: { $ne: null } })) > 0;
      const webauthnCredentialCount = await em.count(WebauthnCredential, { user: user.id });
      const recoveryCodesRemaining = await countRemainingRecoveryCodes(em, user.id);
      res.status(200).json({
        totp_enabled: totpEnabled,
        webauthn_enabled: webauthnCredentialCount > 0,
        webauthn_credential_count: webauthnCredentialCount,
        recovery_codes_remaining: recoveryCodesRemaining,
      });
    })().catch(next);
  };

  const enrollTotp: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const user = req.authUser!;
      const body = req.body as { current_password: string };
      await requireStepUp(user, body);
      const result = await enrollTotpDomain(em, user.id);
      res.status(200).json({ otpauth_uri: result.otpauthUri, secret: result.secret });
    })().catch(next);
  };

  const confirmTotp: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const user = req.authUser!;
      const body = req.body as { code: string };
      const recoveryCodes = await confirmTotpDomain(em, user.id, body.code);
      recordAuditEvent(em, {
        actorUserId: user.id,
        action: "totp_confirmed",
        targetType: "user",
        targetId: user.id,
      });
      await em.flush();
      res.status(200).json({ recovery_codes: recoveryCodes });
    })().catch(next);
  };

  const disableTotp: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const user = req.authUser!;
      const body = req.body as { current_password: string };
      await requireStepUp(user, body);
      await disableTotpDomain(em, user.id);
      recordAuditEvent(em, {
        actorUserId: user.id,
        action: "totp_disabled",
        targetType: "user",
        targetId: user.id,
      });
      await em.flush();
      res.status(204).end();
    })().catch(next);
  };

  const regenerateRecoveryCodes: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const user = req.authUser!;
      const body = req.body as { current_password: string };
      await requireStepUp(user, body);
      const codes = await issueRecoveryCodes(em, user.id);
      recordAuditEvent(em, {
        actorUserId: user.id,
        action: "recovery_codes_regenerated",
        targetType: "user",
        targetId: user.id,
      });
      await em.flush();
      res.status(200).json({ recovery_codes: codes });
    })().catch(next);
  };

  /** PUBLIC. `mfa_token` is REQUIRED -- see this file's top doc comment. Runs
   *  `verifyTotpCode`/`issueSession` under the target user's own DEK context (`withUserDek`),
   *  since `UserTotp.secret` is `EncryptedTextType` and no middleware has opened one yet. */
  const verifyTotp: RequestHandler = (req, res, next) => {
    void (async () => {
      const rootEm = forkEm();
      const userId = await requireMfaUserId(req, mfaKey);
      await assertNotLocked(rootEm, userId);
      const body = req.body as { code: string };
      try {
        await withUserDek(rootEm, userId, secretKey, (em) => verifyTotpCode(em, userId, body.code));
      } catch (err) {
        await recordFactorFailure(rootEm, userId);
        recordAuditEvent(rootEm, {
          actorUserId: userId,
          action: "login_2fa_totp_failure",
          targetType: "user",
          targetId: userId,
        });
        await rootEm.flush();
        throw err;
      }
      await recordFactorSuccess(rootEm, userId);
      recordAuditEvent(rootEm, {
        actorUserId: userId,
        action: "login_2fa_totp_success",
        targetType: "user",
        targetId: userId,
        ipAddress: req.ip ?? null,
      });
      await rootEm.flush();
      res.clearCookie(MFA_COOKIE_NAME, { path: "/api/v1/auth" });
      // `User`/`UserSession`/`RefreshToken` carry no `EncryptedTextType` fields (only
      // `UserTotp.secret` does) -- `issueSession` needs no DEK context at all, unlike the
      // `verifyTotpCode` call above.
      const user = (await rootEm.findOne(User, { id: userId }))!;
      await issueSession(rootEm, user, req, res, { appEnv, secretKey });
    })().catch(next);
  };

  /** PUBLIC. `mfa_token` is REQUIRED. Recovery-code lookup is DEK-free (`RecoveryCode.codeHash`
   *  is a plain hash, not `EncryptedTextType`) -- no `withUserDek` needed for the verify step
   *  itself, only for consistency the resolved user is compared against the `mfa_token`'s own
   *  `sub` (defense in depth: a code can only complete the SAME login attempt that produced the
   *  mfa_token, never a different account's). */
  const verifyRecoveryCode: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = forkEm();
      const mfaUserId = await requireMfaUserId(req, mfaKey);
      await assertNotLocked(em, mfaUserId);
      const body = req.body as { recovery_code: string };
      let user;
      try {
        user = await verifyRecoveryCodeDomain(em, body.recovery_code);
        if (user.id !== mfaUserId) {
          throw new TwoFactorError(401, "invalid_recovery_code");
        }
      } catch (err) {
        await recordFactorFailure(em, mfaUserId);
        recordAuditEvent(em, {
          actorUserId: mfaUserId,
          action: "login_2fa_recovery_failure",
          targetType: "user",
          targetId: mfaUserId,
        });
        await em.flush();
        throw err;
      }
      await recordFactorSuccess(em, mfaUserId);
      recordAuditEvent(em, {
        actorUserId: mfaUserId,
        action: "login_2fa_recovery_success",
        targetType: "user",
        targetId: mfaUserId,
        ipAddress: req.ip ?? null,
      });
      res.clearCookie(MFA_COOKIE_NAME, { path: "/api/v1/auth" });
      await issueSession(em, user, req, res, { appEnv, secretKey });
    })().catch(next);
  };

  const webauthnRegisterOptions: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const user = req.authUser!;
      const body = req.body as { current_password: string };
      await requireStepUp(user, body);
      const config = requireWebauthnConfig();
      const result = await webauthnRegisterOptionsDomain(em, user, config);
      res.status(200).json({ public_key: result.publicKey, challenge_id: result.challengeId });
    })().catch(next);
  };

  const webauthnRegisterVerify: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const user = req.authUser!;
      const config = requireWebauthnConfig();
      const body = req.body as { challenge_id: string; credential: unknown; label?: string };
      const cred = await webauthnRegisterVerifyDomain(em, user, config, {
        challengeId: body.challenge_id,
        credential: body.credential as Parameters<typeof webauthnRegisterVerifyDomain>[3]["credential"],
        label: body.label,
      });
      recordAuditEvent(em, {
        actorUserId: user.id,
        action: "webauthn_credential_registered",
        targetType: "webauthn_credential",
        targetId: cred.id,
      });
      await em.flush();
      res.status(200).json(serializeCredential(cred));
    })().catch(next);
  };

  /** PUBLIC. `username` narrows `allowCredentials` for the passwordless flow only -- see
   *  `domain/two-factor.ts::webauthnAuthenticateOptions`'s own doc comment for the full
   *  enumeration-safety rationale. */
  const webauthnAuthenticateOptions: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = forkEm();
      const config = requireWebauthnConfig();
      const mfaUserId = await readMfaUserId(req, mfaKey);
      const body = req.body as { username?: string };
      const result = await webauthnAuthenticateOptionsDomain(em, config, mfaUserId, body.username);
      res.status(200).json({ public_key: result.publicKey, challenge_id: result.challengeId });
    })().catch(next);
  };

  /** PUBLIC. Completes EITHER a 2nd-factor challenge (`mfa_token` present) or a standalone
   *  passwordless login (absent) -- see `domain/two-factor.ts::webauthnAuthenticateVerify`'s doc
   *  comment for how the two branches are kept from crossing (challenge ownership + credential
   *  ownership, never a hint). */
  const webauthnAuthenticateVerify: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = forkEm();
      const config = requireWebauthnConfig();
      const mfaUserId = await readMfaUserId(req, mfaKey);
      if (mfaUserId !== null) {
        await assertNotLocked(em, mfaUserId);
      }
      const body = req.body as { challenge_id: string; credential: unknown };
      let user;
      try {
        user = await webauthnAuthenticateVerifyDomain(
          em,
          config,
          {
            challengeId: body.challenge_id,
            credential: body.credential as Parameters<
              typeof webauthnAuthenticateVerifyDomain
            >[2]["credential"],
          },
          mfaUserId,
        );
      } catch (err) {
        if (mfaUserId !== null) {
          await recordFactorFailure(em, mfaUserId);
          recordAuditEvent(em, {
            actorUserId: mfaUserId,
            action: "login_2fa_webauthn_failure",
            targetType: "user",
            targetId: mfaUserId,
          });
          await em.flush();
        }
        throw err;
      }
      if (mfaUserId !== null) {
        await recordFactorSuccess(em, mfaUserId);
      }
      recordAuditEvent(em, {
        actorUserId: user.id,
        action: mfaUserId !== null ? "login_2fa_webauthn_success" : "login_passwordless_webauthn_success",
        targetType: "user",
        targetId: user.id,
        ipAddress: req.ip ?? null,
      });
      res.clearCookie(MFA_COOKIE_NAME, { path: "/api/v1/auth" });
      await issueSession(em, user, req, res, { appEnv, secretKey });
    })().catch(next);
  };

  const listWebauthnCredentials: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const user = req.authUser!;
      const creds = await listWebauthnCredentialsDomain(em, user.id);
      res.status(200).json(creds.map(serializeCredential));
    })().catch(next);
  };

  const deleteWebauthnCredential: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const user = req.authUser!;
      const credentialId = String(req.params.credential_id);
      const deleted = await deleteWebauthnCredentialDomain(em, user.id, credentialId);
      if (deleted === null) {
        res.status(404).json({ detail: { error: "not_found" } });
        return;
      }
      recordAuditEvent(em, {
        actorUserId: user.id,
        action: "webauthn_credential_deleted",
        targetType: "webauthn_credential",
        targetId: deleted.id,
      });
      await em.flush();
      res.status(204).end();
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/auth/2fa/status", getTwoFactorStatus),
      route("post", "/api/v1/auth/2fa/totp/enroll", enrollTotp),
      route("post", "/api/v1/auth/2fa/totp/confirm", confirmTotp),
      route("delete", "/api/v1/auth/2fa/totp", disableTotp),
      route("post", "/api/v1/auth/2fa/recovery-codes/regenerate", regenerateRecoveryCodes),
      route("post", "/api/v1/auth/2fa/verify", verifyTotp),
      route("post", "/api/v1/auth/2fa/recovery", verifyRecoveryCode),
      route("post", "/api/v1/auth/webauthn/register/options", webauthnRegisterOptions),
      route("post", "/api/v1/auth/webauthn/register/verify", webauthnRegisterVerify),
      route("post", "/api/v1/auth/webauthn/authenticate/options", webauthnAuthenticateOptions),
      route("post", "/api/v1/auth/webauthn/authenticate/verify", webauthnAuthenticateVerify),
      route("get", "/api/v1/auth/webauthn/credentials", listWebauthnCredentials),
      route("delete", "/api/v1/auth/webauthn/credentials/:credential_id", deleteWebauthnCredential),
    ],
  };
}
