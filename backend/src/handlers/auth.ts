/**
 * Phase F2 task 1 -- HTTP handler layer for the `auth` resource group (11 operations), a straight
 * port of `api/auth.py`. Every handler here is intentionally thin plumbing: cookie IO, JWT
 * issuance, and request/response shaping. The actual business rules it leans on already exist
 * upstream (Phase F0's `auth/session.ts`::`enforceIdleTimeout`/`hashToken`, Phase E's
 * `domain/users.ts`::`verifyPassword`/`changePassword`/`revokeSessionTokens`) -- this module does
 * not re-implement any of them, per the plan's "no inline business/auth logic in handlers" rule.
 *
 * Ground-truth deltas from the Python source, flagged explicitly (not silently ported around):
 *  - The contract's `MeResponse.must_change_password` is snake_case, whereas the live Python
 *    schema actually serializes `mustChangePassword` (camelCase) -- a pre-existing FE/BE
 *    inconsistency the contract deliberately corrects (see `api/src/*.tsp` comment reproduced in
 *    `generated/api-types.d.ts`). This handler serves the CONTRACT's snake_case field.
 *  - `TokenResponse.token_type` has no Python-side equivalent computation (the pydantic schema
 *    defaults it to `"bearer"|` with no code ever overriding it) -- always emitted as the literal
 *    `"bearer"` here for the same reason.
 *  - `ip_first`/`ip_last` (session tracking): Node's `req.ip` reports loopback/IPv4 connections
 *    in IPv4-mapped-IPv6 notation (`::ffff:127.0.0.1`), whereas Python's `request.client.host`
 *    (an ASGI scope tuple) reports plain dotted-quad (`127.0.0.1`) for the same physical
 *    connection -- confirmed via parity-smoke (identical loopback client, divergent stored
 *    strings). Normalized below (`normalizeIp`) to match Python's form, since these values are
 *    surfaced verbatim in the sessions UI/security review and the `::ffff:` prefix is Node
 *    plumbing leaking into a value the FE and Python both treat as a plain IP string.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { EntityManager } from "@mikro-orm/core";
import { randomBytes } from "node:crypto";

import { AuthError } from "../auth/errors.js";
import { issueAccessToken } from "../auth/jwt.js";
import { getCurrentSessionByRefreshToken, hashToken } from "../auth/session.js";
import { DEFAULT_IDLE_TTL_SECONDS, getIdleTtlSeconds } from "../auth/session-settings.js";
import { jwtSigningKey } from "../crypto/encryption.js";
import { changePassword, revokeSessionTokens, updateUser, verifyPassword } from "../domain/users.js";
import { acceptInvite as acceptInviteDomain } from "../domain/invites.js";
import { recordAuditEvent } from "../domain/audit-log.js";
import { RefreshToken, User, UserSession } from "../entities/users.js";
import { route, type HandlerRoute } from "./route-types.js";

/** Strips the IPv4-mapped-IPv6 prefix Node reports for IPv4 loopback/dual-stack connections, so
 *  stored `ip_first`/`ip_last` values match Python's `request.client.host` plain dotted-quad form
 *  for the same physical connection. Leaves genuine IPv6 addresses (no embedded IPv4 suffix)
 *  untouched. */
function normalizeIp(ip: string | null): string | null {
  if (ip === null) return null;
  return ip.startsWith("::ffff:") ? ip.slice("::ffff:".length) : ip;
}

const ACCESS_COOKIE_NAME = "access_token";
const REFRESH_COOKIE_NAME = "refresh_token";
const DEVICE_COOKIE_NAME = "device_binding";

/** Matches `config.py` defaults exactly (`access_token_expire_minutes`, `refresh_token_expire_days`). */
const ACCESS_TOKEN_EXPIRE_MINUTES = Number(process.env.ACCESS_TOKEN_EXPIRE_MINUTES ?? 15);
const REFRESH_TOKEN_EXPIRE_DAYS = Number(process.env.REFRESH_TOKEN_EXPIRE_DAYS ?? 7);

export interface AuthHandlerDeps {
  /** Public routes (login/refresh) run before F0's auth middleware, so they fork their own EM. */
  forkEm: () => EntityManager;
  secretKey: string;
  /** `app_env !== 'development'` per `config.py::secure_cookies` -- Phase F2.1 cookie-flags rule. */
  appEnv: string;
}

function cookieOptions(appEnv: string, maxAgeSeconds: number) {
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

function serializeMe(user: User, session: UserSession | null, idleTtlSeconds: number | null) {
  const idleExpiresAt = session?.idleExpiresAt ?? null;
  return {
    id: user.id,
    username: user.username,
    is_superadmin: user.isSuperadmin,
    must_change_password: user.mustChangePassword,
    first_name: user.firstName ?? undefined,
    last_name: user.lastName ?? undefined,
    email: user.email ?? undefined,
    idle_expires_at: idleExpiresAt?.toISOString(),
    idle_expires_in_seconds: idleExpiresInSeconds(idleExpiresAt),
    idle_ttl_seconds: idleTtlSeconds ?? undefined,
  };
}

function serializeToken(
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

function serializeSession(session: UserSession, currentSessionId: string | null) {
  return {
    id: session.id,
    device_label: session.deviceLabel ?? undefined,
    user_agent: session.userAgent ?? undefined,
    ip_first: session.ipFirst ?? undefined,
    ip_last: session.ipLast ?? undefined,
    last_seen_at: session.lastSeenAt.toISOString(),
    created_at: session.createdAt.toISOString(),
    revoked_at: session.revokedAt?.toISOString(),
    is_current: session.id === currentSessionId,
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

async function createRefreshToken(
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

export function createAuthHandlers(deps: AuthHandlerDeps): { routes: HandlerRoute[] } {
  const { forkEm, secretKey, appEnv } = deps;
  const jwtKey = jwtSigningKey(secretKey);

  const login: RequestHandler = (req, res, next) => {
    void (async () => {
      const { username, password } = req.body as { username: string; password: string };
      const em = forkEm();
      const identifier = username;
      const candidates = await em.find(User, {
        $or: [{ username: identifier }, { email: identifier.toLowerCase() }],
      });
      const user = candidates[0] ?? null;
      if (user === null || !user.isActive || !(await verifyPassword(password, user.passwordHash))) {
        // Phase I.6 (plan §9 item 6): flush explicitly here -- this is the one auth-handler path
        // that throws before any of the handler's own later `em.flush()` calls would otherwise
        // carry this audit row along with it.
        recordAuditEvent(em, {
          actorUserId: user?.id ?? null,
          action: "login_failure",
          targetType: "user",
          targetId: user?.id,
          metadata: { attempted_identifier: identifier },
          ipAddress: normalizeIp(req.ip ?? null),
        });
        await em.flush();
        throw new AuthError("invalid_credentials");
      }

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
      recordAuditEvent(em, {
        actorUserId: user.id,
        action: "login_success",
        targetType: "user",
        targetId: user.id,
        ipAddress: remoteIp,
      });
      await em.flush();

      res.cookie(ACCESS_COOKIE_NAME, accessToken, cookieOptions(appEnv, expiresIn));
      res.cookie(
        REFRESH_COOKIE_NAME,
        refreshTokenRaw,
        cookieOptions(appEnv, REFRESH_TOKEN_EXPIRE_DAYS * 86_400),
      );
      res.cookie(DEVICE_COOKIE_NAME, deviceCookie, cookieOptions(appEnv, 90 * 86_400));
      res.status(200).json(serializeToken(accessToken, expiresIn, session, ttl));
    })().catch(next);
  };

  const logout: RequestHandler = (req, res, next) => {
    void (async () => {
      const cookieValue = readRawCookie(req, REFRESH_COOKIE_NAME);
      if (cookieValue) {
        const em = forkEm();
        const tokenHash = hashToken(cookieValue);
        const tokenRow = await em.findOne(RefreshToken, { tokenHash });
        if (tokenRow !== null) {
          await revokeSessionTokens(em, tokenRow.session.id, "logout");
          recordAuditEvent(em, {
            actorUserId: tokenRow.user.id,
            action: "logout",
            targetType: "user",
            targetId: tokenRow.user.id,
            ipAddress: normalizeIp(req.ip ?? null),
          });
          await em.flush();
        }
      }
      res.clearCookie(ACCESS_COOKIE_NAME, { path: "/" });
      res.clearCookie(REFRESH_COOKIE_NAME, { path: "/" });
      res.clearCookie(DEVICE_COOKIE_NAME, { path: "/" });
      res.status(204).end();
    })().catch(next);
  };

  const refresh: RequestHandler = (req, res, next) => {
    void (async () => {
      const rawRefreshToken = readRawCookie(req, REFRESH_COOKIE_NAME);
      const deviceBinding = readRawCookie(req, DEVICE_COOKIE_NAME);
      if (!rawRefreshToken || !deviceBinding) {
        throw new AuthError("refresh_failed");
      }
      const em = forkEm();
      const tokenHash = hashToken(rawRefreshToken);
      const tokenRow = await em.findOne(RefreshToken, { tokenHash });
      const now = new Date();
      if (
        tokenRow === null ||
        tokenRow.revokedAt != null ||
        tokenRow.expiresAt.getTime() <= now.getTime()
      ) {
        throw new AuthError("refresh_failed");
      }
      const userSession = await em.findOne(UserSession, { id: tokenRow.session.id });
      if (userSession === null || userSession.revokedAt != null) {
        throw new AuthError("refresh_failed");
      }
      if (userSession.deviceCookieHash !== hashToken(deviceBinding)) {
        await revokeSessionTokens(em, userSession.id, "device_mismatch");
        await em.flush();
        throw new AuthError("refresh_failed");
      }
      const user = await em.findOne(User, { id: tokenRow.user.id });
      if (user === null || !user.isActive) {
        throw new AuthError("refresh_failed");
      }

      const ttl = await getIdleTtlSeconds(em, DEFAULT_IDLE_TTL_SECONDS);
      tokenRow.revokedAt = now;
      userSession.lastSeenAt = now;
      userSession.idleExpiresAt = new Date(now.getTime() + ttl * 1000);
      const refreshRaw = await createRefreshToken(em, user, userSession);
      const expiresIn = ACCESS_TOKEN_EXPIRE_MINUTES * 60;
      const accessToken = await issueAccessToken(
        { sub: user.id, isSuperadmin: user.isSuperadmin, sid: userSession.id },
        jwtKey,
        expiresIn,
      );
      await em.flush();

      res.cookie(ACCESS_COOKIE_NAME, accessToken, cookieOptions(appEnv, expiresIn));
      res.cookie(
        REFRESH_COOKIE_NAME,
        refreshRaw,
        cookieOptions(appEnv, REFRESH_TOKEN_EXPIRE_DAYS * 86_400),
      );
      res.status(200).json(serializeToken(accessToken, expiresIn, userSession, ttl));
    })().catch(next);
  };

  const getMe: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const session = req.authSession ?? null;
      const ttl = session !== null ? await getIdleTtlSeconds(em, DEFAULT_IDLE_TTL_SECONDS) : null;
      res.status(200).json(serializeMe(user, session, ttl));
    })().catch(next);
  };

  /** Phase I.1 (plan §9 item 1): self-service profile update -- deliberately reuses
   *  `domain/users.ts::updateUser` (the same function the admin `PATCH /users/:id` handler calls),
   *  but only ever forwards the 3 self-service-safe fields from the request body. Nothing here can
   *  set `isSuperadmin`/`isActive`/`mustChangePassword` even if a caller injected those keys into
   *  the JSON body -- express-openapi-validator already strips unknown properties per the
   *  `SelfProfileUpdateRequest` contract shape, but the explicit narrow object below is the real
   *  guarantee, not reliance on validator behavior alone. */
  const updateMe: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const session = req.authSession ?? null;
      const body = req.body as { first_name?: string | null; last_name?: string | null; email?: string | null };
      const updated = await updateUser(em, user, {
        firstName: body.first_name,
        lastName: body.last_name,
        email: body.email,
      });
      const ttl = session !== null ? await getIdleTtlSeconds(em, DEFAULT_IDLE_TTL_SECONDS) : null;
      res.status(200).json(serializeMe(updated, session, ttl));
    })().catch(next);
  };

  const heartbeat: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const session = req.authSession;
      if (session === undefined) {
        throw new AuthError("no_session");
      }
      const ttl = await getIdleTtlSeconds(em, DEFAULT_IDLE_TTL_SECONDS);
      const now = new Date();
      session.lastSeenAt = now;
      session.idleExpiresAt = new Date(now.getTime() + ttl * 1000);
      await em.flush();
      res.status(200).json({
        idle_expires_at: session.idleExpiresAt.toISOString(),
        idle_expires_in_seconds: idleExpiresInSeconds(session.idleExpiresAt) ?? 0,
        idle_ttl_seconds: ttl,
      });
    })().catch(next);
  };

  /** Fixed 600s extension, per plan §8 Phase F2.1 -- deliberately NOT `getIdleTtlSeconds`-derived. */
  const extendSession: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const session = req.authSession;
      if (session === undefined) {
        throw new AuthError("no_session");
      }
      const ttl = await getIdleTtlSeconds(em, DEFAULT_IDLE_TTL_SECONDS);
      const now = new Date();
      session.lastSeenAt = now;
      session.idleExpiresAt = new Date(now.getTime() + 600 * 1000);
      await em.flush();
      res.status(200).json({
        idle_expires_at: session.idleExpiresAt.toISOString(),
        idle_expires_in_seconds: idleExpiresInSeconds(session.idleExpiresAt) ?? 0,
        idle_ttl_seconds: ttl,
      });
    })().catch(next);
  };

  const patchPassword: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const session = req.authSession ?? null;
      const body = req.body as { current_password: string; new_password: string };
      await changePassword(em, user, session, {
        currentPassword: body.current_password,
        newPassword: body.new_password,
      });
      recordAuditEvent(em, {
        actorUserId: user.id,
        action: "password_changed",
        targetType: "user",
        targetId: user.id,
      });
      await em.flush();
      res.status(204).end();
    })().catch(next);
  };

  /** Phase I.12 (plan §9 item 12): PUBLIC route (see PUBLIC_ROUTES in middleware/auth.ts) -- runs
   *  before F0's auth middleware, so it forks its own EM rather than reading `req.authEm` (which
   *  won't be set), same convention as `providers.ts::providerCallback`. */
  const acceptInvite: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = forkEm();
      const body = req.body as { token: string; password: string };
      const user = await acceptInviteDomain(em, body.token, body.password);
      recordAuditEvent(em, {
        actorUserId: user.id,
        action: "invite_accepted",
        targetType: "user",
        targetId: user.id,
      });
      await em.flush();
      res.status(204).end();
    })().catch(next);
  };

  const listSessions: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const currentSessionId = req.authSession?.id ?? null;
      const sessions = await em.find(UserSession, { user: user.id, revokedAt: null });
      res.status(200).json(sessions.map((s) => serializeSession(s, currentSessionId)));
    })().catch(next);
  };

  const revokeSession: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const sessionId = String(req.params.session_id);
      const target = await em.findOne(UserSession, { id: sessionId });
      if (target === null || target.user.id !== user.id) {
        res.status(404).json({ detail: { error: "not_found" } });
        return;
      }
      await revokeSessionTokens(em, sessionId, "user_revoked");
      await em.flush();
      res.status(204).end();
    })().catch(next);
  };

  const revokeOtherSessions: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const currentSessionId = req.authSession?.id ?? null;
      const sessions = await em.find(UserSession, { user: user.id });
      for (const s of sessions) {
        if (s.id === currentSessionId) {
          continue;
        }
        await revokeSessionTokens(em, s.id, "revoke_others");
      }
      await em.flush();
      res.status(204).end();
    })().catch(next);
  };

  return {
    routes: [
      route("post", "/api/v1/auth/login", login),
      route("post", "/api/v1/auth/logout", logout),
      route("post", "/api/v1/auth/refresh", refresh),
      route("get", "/api/v1/auth/me", getMe),
      route("patch", "/api/v1/auth/me", updateMe),
      route("post", "/api/v1/auth/heartbeat", heartbeat),
      route("post", "/api/v1/auth/extend", extendSession),
      route("patch", "/api/v1/auth/me/password", patchPassword),
      route("get", "/api/v1/auth/sessions", listSessions),
      route("delete", "/api/v1/auth/sessions/:session_id", revokeSession),
      route("post", "/api/v1/auth/sessions/revoke-others", revokeOtherSessions),
      route("post", "/api/v1/auth/accept-invite", acceptInvite),
    ],
  };
}

/** Cookie header read helper for the two PUBLIC routes (login/refresh run before F0's auth
 *  middleware, so there is no parsed-cookie jar on `req` yet -- mirrors `middleware/auth.ts`'s own
 *  hand-rolled parser rather than pulling in `cookie-parser` for one field read). */
function readRawCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) {
    return null;
  }
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) {
      continue;
    }
    const key = part.slice(0, eq).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return null;
}

// Re-exported for app.ts wiring convenience.
export type { HandlerRoute };
