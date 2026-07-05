/**
 * Express port of `api/deps.py`'s auth dependency chain (`get_current_user_optional` ->
 * `_enforce_idle_timeout` -> `get_current_user` / `get_current_user_allow_password_change` ->
 * `require_superadmin`), collapsed into one ordered middleware because Express has no per-route
 * dependency-injection graph the way FastAPI does. Plan §8 Phase F0 task 1: this is the ONLY place
 * that parses the auth cookie/header, verifies the JWT, enforces idle-timeout, gates on
 * `must_change_password`, and opens the request's DEK context -- no handler may reimplement any
 * of this inline.
 *
 * Ground-truth note (Python source, not the plan text): `get_current_user_allow_password_change`
 * is used by TWO routes in `auth.py`, not one -- `GET /me` (so the frontend can read the
 * `mustChangePassword` flag and redirect) AND `PATCH /me/password` (so the user can actually change
 * it). The plan's F0 acceptance bullet names only the PATCH route as "the" bypass; this port
 * bypasses both, matching Python's actual dependency wiring (a must-change-password user calling
 * `GET /auth/me` in Python gets 200, not 403 -- gating that route would break the very redirect
 * flow the docstring on that route describes). Flagged explicitly per this task's instructions to
 * report plan/source deltas.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { EntityManager } from "@mikro-orm/core";

import { withDekContext } from "../crypto/dek-context.js";
import { decryptBytes, dekMasterKey, jwtSigningKey } from "../crypto/encryption.js";
import { enforceIdleTimeout } from "../auth/session.js";
import { AuthError, ForbiddenError } from "../auth/errors.js";
import { verifyAccessToken } from "../auth/jwt.js";
import { DEFAULT_IDLE_TTL_SECONDS } from "../auth/session-settings.js";
import { User, UserSession } from "../entities/users.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set once the auth chain resolves a valid, active user for this request. */
      authUser?: User;
      /** The `sid`-resolved session, if the access token carried one. */
      authSession?: UserSession;
      /** Request-scoped `EntityManager` fork opened by the auth chain -- handlers reuse this
       *  instead of forking their own, so writes made under the request's DEK context and this
       *  fork's identity map stay consistent for the lifetime of the request. */
      authEm?: EntityManager;
    }
  }
}

interface RoutePattern {
  method: string;
  regex: RegExp;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Converts an OpenAPI-style `{param}` path template into a matcher regex. `{param}` segments
 *  match one non-`/` path segment, mirroring express-openapi-validator's own route shapes. */
function toRegex(pathTemplate: string): RegExp {
  const pattern = pathTemplate
    .split("/")
    .map((segment) =>
      segment.startsWith("{") && segment.endsWith("}") ? "[^/]+" : escapeRegExp(segment),
    )
    .join("/");
  return new RegExp(`^${pattern}/?$`);
}

function route(method: string, pathTemplate: string): RoutePattern {
  return { method, regex: toRegex(pathTemplate) };
}

/**
 * The exact public allowlist -- originally the 6-route set from plan §8 Phase F0 task 2, verified
 * against `main.py`'s router mounts + each route's own decorator (no route here has any `Depends(
 * get_current_user...)` in the Python source), PLUS 1 net-new Phase I.12 addition (no Python
 * counterpart exists for this route at all):
 *   - `POST /api/v1/auth/login`               (`auth.py::login`)
 *   - `POST /api/v1/auth/logout`               (`auth.py::logout` -- corrected here: the doc
 *     comment above previously asserted "no route here has any Depends(get_current_user...)"
 *     while itself omitting logout, which has no such dependency either. Python's `logout` takes
 *     only an optional `refresh_token` cookie, never a `current_user`, so it must run before F0's
 *     auth chain the same as login/refresh -- otherwise a caller with only a valid refresh cookie
 *     and no/expired access token 401s on logout in Node but not in Python.)
 *   - `POST /api/v1/auth/refresh`              (`auth.py::refresh`)
 *   - `GET  /api/v1/providers/{type}/callback` (`providers.py::provider_callback`)
 *   - `POST /api/v1/email/webhooks/{provider}` (`email_webhooks.py::ingest_email_webhook`)
 *   - `GET  /health`                           (mounted bare, NOT under `/api/v1` -- see `main.py`)
 *   - `POST /api/v1/auth/accept-invite`        (Phase I.12, plan §9 item 12 -- the invitee has no
 *     session/cookie at all yet, by construction; this is the one route an anonymous prospective
 *     user can call)
 *   - `POST /api/v1/auth/2fa/verify`                     (Phase I.4 -- 2nd-factor TOTP completion;
 *     the caller holds only the short-TTL `mfa_token`, never a full session, at this point)
 *   - `POST /api/v1/auth/2fa/recovery`                   (Phase I.4 -- 2nd-factor recovery-code
 *     completion, same partial-auth state as above)
 *   - `POST /api/v1/auth/webauthn/authenticate/options`  (Phase I.4 -- WebAuthn assertion options,
 *     both the 2nd-factor AND the passwordless/discoverable paths run before any session exists)
 *   - `POST /api/v1/auth/webauthn/authenticate/verify`    (Phase I.4 -- WebAuthn assertion verify,
 *     same as above; on success this is one of the 4 places a full session gets minted)
 * Exported so a test can assert this array's exact length/shape (repo-grep-equivalent check per
 * the plan's acceptance criterion) instead of only testing behavior.
 */
export const PUBLIC_ROUTES: readonly RoutePattern[] = [
  route("POST", "/api/v1/auth/login"),
  route("POST", "/api/v1/auth/logout"),
  route("POST", "/api/v1/auth/refresh"),
  route("GET", "/api/v1/providers/{type}/callback"),
  route("POST", "/api/v1/email/webhooks/{provider}"),
  route("GET", "/health"),
  route("POST", "/api/v1/auth/accept-invite"),
  route("POST", "/api/v1/auth/2fa/verify"),
  route("POST", "/api/v1/auth/2fa/recovery"),
  route("POST", "/api/v1/auth/webauthn/authenticate/options"),
  route("POST", "/api/v1/auth/webauthn/authenticate/verify"),
];

/**
 * The must-change-password gate bypass list -- see this file's top doc comment for why this is 2
 * routes, not the 1 the plan text names.
 */
export const PASSWORD_CHANGE_BYPASS_ROUTES: readonly RoutePattern[] = [
  route("GET", "/api/v1/auth/me"),
  route("PATCH", "/api/v1/auth/me/password"),
];

function matches(routes: readonly RoutePattern[], method: string, path: string): boolean {
  const upperMethod = method.toUpperCase();
  return routes.some((candidate) => candidate.method === upperMethod && candidate.regex.test(path));
}

export function isPublicRoute(method: string, path: string): boolean {
  return matches(PUBLIC_ROUTES, method, path);
}

function isPasswordChangeBypassRoute(method: string, path: string): boolean {
  return matches(PASSWORD_CHANGE_BYPASS_ROUTES, method, path);
}

/** `k=v; k2=v2` cookie-header parsing -- deliberately hand-rolled rather than pulling in a
 *  `cookie-parser` dependency: the auth chain only ever needs to read one cookie
 *  (`access_token`), by exact name, with no attribute (`Max-Age`, `Secure`, ...) parsing required
 *  on the READ side (those only matter when *setting* cookies, which is Phase F2.1's job). */
function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) {
    return cookies;
  }
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) {
      continue;
    }
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key) {
      cookies[key] = decodeURIComponent(value);
    }
  }
  return cookies;
}

/** Matches `get_current_user_optional`'s token extraction: `access_token` cookie first, then a
 *  `Bearer` `Authorization` header. */
function extractAccessToken(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.access_token) {
    return cookies.access_token;
  }
  const authorization = req.headers.authorization;
  if (authorization && authorization.toLowerCase().startsWith("bearer ")) {
    return authorization.slice(7).trim();
  }
  return null;
}

export interface AuthMiddlewareOptions {
  /** Returns a fresh `EntityManager` fork for this request. Callers typically pass
   *  `() => orm.em.fork()`. */
  forkEm: () => EntityManager;
  secretKey: string;
  /** Falls back to `Settings.session_idle_ttl_seconds`'s default (900) when unset, matching
   *  `config.py`. */
  defaultIdleTtlSeconds?: number;
}

/**
 * Builds the auth middleware. Ordered exactly like Python's dependency chain:
 *   1. Public-route allowlist check (skip everything below).
 *   2. Extract + verify the access token -> 401 `unauthorized` on any failure.
 *   3. Load the user; 401 if missing/inactive.
 *   4. If the token carries a `sid`, enforce idle-timeout (401 `session_revoked`/`idle_timeout`).
 *   5. `must_change_password` gate -> 403 `password_change_required`, unless the route is on the
 *      bypass list.
 *   6. Decrypt the user's own DEK and open the Phase C `AsyncLocalStorage` DEK context around the
 *      rest of the request (`next()` and everything it triggers, per `dek-context.ts`'s
 *      `AsyncLocalStorage` semantics -- the context stays live through anything causally started
 *      inside this synchronous `next()` call, including awaited work in downstream handlers).
 */
export function createAuthMiddleware(options: AuthMiddlewareOptions): RequestHandler {
  const { forkEm, secretKey, defaultIdleTtlSeconds = DEFAULT_IDLE_TTL_SECONDS } = options;
  const jwtKey = jwtSigningKey(secretKey);

  return function authMiddleware(req: Request, res: Response, next: NextFunction): void {
    if (isPublicRoute(req.method, req.path)) {
      next();
      return;
    }

    void (async () => {
      const token = extractAccessToken(req);
      if (token === null) {
        throw new AuthError();
      }

      let claims;
      try {
        claims = await verifyAccessToken(token, jwtKey);
      } catch {
        throw new AuthError();
      }

      const subject = claims.sub;
      if (typeof subject !== "string") {
        throw new AuthError();
      }

      const em = forkEm();
      const user = await em.findOne(User, { id: subject });
      if (user === null || !user.isActive) {
        throw new AuthError();
      }

      const sid = claims.sid;
      if (typeof sid === "string") {
        req.authSession = await enforceIdleTimeout(em, sid, defaultIdleTtlSeconds);
      }

      const bypassPasswordGate = isPasswordChangeBypassRoute(req.method, req.path);
      if (user.mustChangePassword && !bypassPasswordGate) {
        throw new ForbiddenError("password_change_required");
      }

      req.authUser = user;
      req.authEm = em;

      const dek = decryptBytes(user.encryptedDek, dekMasterKey(secretKey));
      withDekContext(dek, () => next());
    })().catch(next);
  };
}

/**
 * Port of `deps.py::require_superadmin`. Mounted per-route (after `createAuthMiddleware`'s chain
 * has already populated `req.authUser`), for the `users`, `admin`, `email-settings`,
 * `session-settings`, and `evaluate-now` handler groups (plan §8 Phase F0 task 4).
 */
export const requireSuperadmin: RequestHandler = (req, _res, next) => {
  if (req.authUser === undefined) {
    next(new AuthError());
    return;
  }
  if (!req.authUser.isSuperadmin) {
    next(new ForbiddenError("forbidden"));
    return;
  }
  next();
};
