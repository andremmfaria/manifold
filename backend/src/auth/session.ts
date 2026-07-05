/**
 * Node port of `api/deps.py`'s session-side helpers: `EncryptionService.hash_token`,
 * `get_current_session` (refresh-token-cookie lookup), and `_enforce_idle_timeout` (the
 * idle-timeout check + throttled bump the auth middleware chain runs on every `sid`-bearing
 * access token). `revoke_session_tokens` itself is NOT re-ported here -- Phase E already ported it
 * as `domain/users.ts::revokeSessionTokens`; this module calls that export rather than
 * duplicating it (matches Python, where `deps.py` defines it once and `auth.py` imports it back).
 */
import type { EntityManager } from "@mikro-orm/core";
import { createHash } from "node:crypto";

import { revokeSessionTokens } from "../domain/users.js";
import { RefreshToken, UserSession } from "../entities/users.js";
import { AuthError } from "./errors.js";
import { getIdleTtlSeconds } from "./session-settings.js";

/** Throttle window for bumping `last_seen_at`/`idle_expires_at` on every request -- matches
 *  `deps.py`'s `_BUMP_THROTTLE_SECONDS`. Any authenticated request within this window skips the
 *  DB write, to avoid hammering the DB on high-frequency polling clients. */
export const BUMP_THROTTLE_SECONDS = 30;

/** Matches `EncryptionService.hash_token`: raw SHA-256 hex digest, no salt/pepper. Used to look up
 *  refresh tokens and device-binding cookies by their stored hash, never the raw secret. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Port of `deps.py::get_current_session`: resolves the `UserSession` tied to a raw refresh-token
 * cookie value via its stored hash. Returns `null` if no cookie was supplied or no matching,
 * non-revoked... (Python does NOT filter revoked here -- it returns whatever `RefreshToken` row
 * hashes match, revoked or not; the revoked-check belongs to `/refresh`'s own logic, not this
 * lookup). Ported as-is: no revoked-filter added here, matching Python exactly.
 */
export async function getCurrentSessionByRefreshToken(
  em: EntityManager,
  rawRefreshToken: string | null,
): Promise<UserSession | null> {
  if (rawRefreshToken === null) {
    return null;
  }
  const tokenHash = hashToken(rawRefreshToken);
  const refreshToken = await em.findOne(RefreshToken, { tokenHash }, { populate: ["session"] });
  return refreshToken?.session ?? null;
}

/**
 * Port of `deps.py::_enforce_idle_timeout`. Called by the auth middleware whenever the access
 * token carries a `sid` claim. Three outcomes, exactly matching Python:
 *   1. Session missing or already revoked -> throws `AuthError("session_revoked")`.
 *   2. `idle_expires_at` is in the past -> revokes all session tokens (reason `"idle_timeout"`),
 *      flushes, then throws `AuthError("idle_timeout")`.
 *   3. Otherwise, if more than `BUMP_THROTTLE_SECONDS` have elapsed since `last_seen_at` (or it was
 *      never set), bumps `last_seen_at`/`idle_expires_at` and flushes (throttled write).
 * Returns the loaded `UserSession` on success, so callers (the auth middleware) can attach it to
 * the request without a second fetch.
 */
export async function enforceIdleTimeout(
  em: EntityManager,
  sid: string,
  defaultIdleTtlSeconds: number,
): Promise<UserSession> {
  const userSession = await em.findOne(UserSession, { id: sid });
  if (userSession === null || userSession.revokedAt != null) {
    throw new AuthError("session_revoked");
  }

  const now = new Date();
  const idleExpiresAt = userSession.idleExpiresAt;
  if (idleExpiresAt != null && now.getTime() > idleExpiresAt.getTime()) {
    await revokeSessionTokens(em, sid, "idle_timeout");
    await em.flush();
    throw new AuthError("idle_timeout");
  }

  const lastSeen = userSession.lastSeenAt;
  const elapsedMs = lastSeen == null ? null : now.getTime() - lastSeen.getTime();
  if (elapsedMs === null || elapsedMs > BUMP_THROTTLE_SECONDS * 1000) {
    const ttl = await getIdleTtlSeconds(em, defaultIdleTtlSeconds);
    userSession.lastSeenAt = now;
    userSession.idleExpiresAt = new Date(now.getTime() + ttl * 1000);
    await em.flush();
  }

  return userSession;
}
