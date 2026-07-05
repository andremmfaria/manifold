/**
 * Phase I.4 (`.plans/redesign/passkeys-2fa-design.md` §3): "Extract session-creation block
 * (handlers/auth.ts:188-234) into shared issueSession(em, user, req, res)". Pulled out of
 * `handlers/auth.ts` into its own module (rather than one handler file importing another's
 * internals) so both `login` (no 2FA) and every 2FA-verify-success path (`handlers/two-factor.ts`:
 * `verifyTotp`/`verifyRecoveryCode`/`webauthnAuthenticateVerify`) call the exact same
 * cookie-issuance logic -- there must be only ONE place a real session gets minted, or the two
 * copies drift (e.g. one forgets a cookie flag) and the "no full session before 2FA passes"
 * guarantee becomes two guarantees that could disagree.
 */
import type { Request, Response } from "express";
import type { EntityManager } from "@mikro-orm/core";
import { randomBytes } from "node:crypto";

import { hashToken } from "./session.js";
import { DEFAULT_IDLE_TTL_SECONDS, getIdleTtlSeconds } from "./session-settings.js";
import { issueAccessToken } from "./jwt.js";
import { jwtSigningKey } from "../crypto/encryption.js";
import { RefreshToken, User, UserSession } from "../entities/users.js";

export const ACCESS_COOKIE_NAME = "access_token";
export const REFRESH_COOKIE_NAME = "refresh_token";
export const DEVICE_COOKIE_NAME = "device_binding";

/** Matches `config.py` defaults exactly (`access_token_expire_minutes`, `refresh_token_expire_days`). */
export const ACCESS_TOKEN_EXPIRE_MINUTES = Number(process.env.ACCESS_TOKEN_EXPIRE_MINUTES ?? 15);
export const REFRESH_TOKEN_EXPIRE_DAYS = Number(process.env.REFRESH_TOKEN_EXPIRE_DAYS ?? 7);

export function cookieOptions(appEnv: string, maxAgeSeconds: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: appEnv !== "development",
    maxAge: maxAgeSeconds * 1000,
    path: "/",
  };
}

function idleExpiresInSeconds(idleExpiresAt: Date | null | undefined): number | undefined {
  if (idleExpiresAt == null) {
    return undefined;
  }
  return Math.max(0, Math.floor((idleExpiresAt.getTime() - Date.now()) / 1000));
}

export function serializeToken(
  accessToken: string,
  expiresIn: number,
  session: UserSession,
  idleTtlSeconds: number,
) {
  return {
    access_token: accessToken,
    token_type: "bearer",
    expires_in: expiresIn,
    idle_expires_at: session.idleExpiresAt?.toISOString(),
    idle_expires_in_seconds: idleExpiresInSeconds(session.idleExpiresAt),
    idle_ttl_seconds: idleTtlSeconds,
  };
}

/** Port of `auth.py::_find_active_session_for_browser`: dedup key is (user_id, user_agent); a
 *  missing user-agent header never dedups (always creates a new session), matching Python's
 *  `if user_agent is None: return None` early-out. */
async function findActiveSessionForBrowser(
  em: EntityManager,
  userId: string,
  userAgent: string | null,
): Promise<UserSession | null> {
  if (userAgent === null) {
    return null;
  }
  return em.findOne(UserSession, {
    user: userId,
    userAgent,
    revokedAt: null,
  });
}

export async function createRefreshToken(
  em: EntityManager,
  user: User,
  session: UserSession,
): Promise<string> {
  const rawToken = randomBytes(36).toString("base64url");
  em.create(RefreshToken, {
    user: em.getReference(User, user.id),
    session: em.getReference(UserSession, session.id),
    tokenHash: hashToken(rawToken),
    issuedAt: new Date(),
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_EXPIRE_DAYS * 86_400_000),
  });
  return rawToken;
}

/** Strips the IPv4-mapped-IPv6 prefix Node reports for IPv4 loopback/dual-stack connections, so
 *  stored `ip_first`/`ip_last` values match Python's `request.client.host` plain dotted-quad form
 *  for the same physical connection. Leaves genuine IPv6 addresses (no embedded IPv4 suffix)
 *  untouched. Duplicated (not imported) from `handlers/auth.ts` -- see this module's own doc
 *  comment on avoiding handler-to-handler imports; a one-line pure string helper is cheap to
 *  duplicate, unlike the session-creation logic itself. */
function normalizeIp(ip: string | null): string | null {
  if (ip === null) return null;
  return ip.startsWith("::ffff:") ? ip.slice("::ffff:".length) : ip;
}

/**
 * Creates (or reuses, per `_find_active_session_for_browser`'s dedup rule) a `UserSession`,
 * issues a refresh token + access token, sets all 3 session cookies, and writes the
 * `TokenResponse` JSON body -- the ONE place a full session gets minted, called by `login`
 * directly (no 2FA) and by every 2FA-verify-success handler (`handlers/two-factor.ts`).
 */
export async function issueSession(
  em: EntityManager,
  user: User,
  req: Request,
  res: Response,
  ctx: { appEnv: string; secretKey: string },
): Promise<void> {
  const jwtKey = jwtSigningKey(ctx.secretKey);
  const userAgent = req.headers["user-agent"] ?? null;
  const existingSession = await findActiveSessionForBrowser(
    em,
    user.id,
    typeof userAgent === "string" ? userAgent : null,
  );
  const ttl = await getIdleTtlSeconds(em, DEFAULT_IDLE_TTL_SECONDS);
  const now = new Date();
  const deviceCookie = randomBytes(24).toString("base64url");
  const remoteIp = normalizeIp(req.ip ?? null);
  const deviceLabelHeader = req.headers["x-device-label"];

  let session: UserSession;
  if (existingSession !== null) {
    existingSession.deviceCookieHash = hashToken(deviceCookie);
    existingSession.lastSeenAt = now;
    existingSession.idleExpiresAt = new Date(now.getTime() + ttl * 1000);
    existingSession.ipLast = remoteIp;
    if (typeof deviceLabelHeader === "string" && deviceLabelHeader.length > 0) {
      existingSession.deviceLabel = deviceLabelHeader;
    }
    await em.nativeUpdate(
      RefreshToken,
      { session: existingSession.id, revokedAt: null },
      { revokedAt: now },
    );
    session = existingSession;
  } else {
    session = em.create(UserSession, {
      user: em.getReference(User, user.id),
      deviceCookieHash: hashToken(deviceCookie),
      deviceLabel: typeof deviceLabelHeader === "string" ? deviceLabelHeader : null,
      userAgent: typeof userAgent === "string" ? userAgent : null,
      ipFirst: remoteIp,
      ipLast: remoteIp,
      lastSeenAt: now,
      createdAt: now,
      idleExpiresAt: new Date(now.getTime() + ttl * 1000),
    });
  }
  await em.flush();

  const refreshTokenRaw = await createRefreshToken(em, user, session);
  const expiresIn = ACCESS_TOKEN_EXPIRE_MINUTES * 60;
  const accessToken = await issueAccessToken(
    { sub: user.id, isSuperadmin: user.isSuperadmin, sid: session.id },
    jwtKey,
    expiresIn,
  );
  await em.flush();

  res.cookie(ACCESS_COOKIE_NAME, accessToken, cookieOptions(ctx.appEnv, expiresIn));
  res.cookie(
    REFRESH_COOKIE_NAME,
    refreshTokenRaw,
    cookieOptions(ctx.appEnv, REFRESH_TOKEN_EXPIRE_DAYS * 86_400),
  );
  res.cookie(DEVICE_COOKIE_NAME, deviceCookie, cookieOptions(ctx.appEnv, 90 * 86_400));
  res.status(200).json(serializeToken(accessToken, expiresIn, session, ttl));
}
