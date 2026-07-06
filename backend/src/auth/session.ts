import { randomUUID } from "node:crypto";
import type { AppDb } from "../db/index.js";
import * as sessionsRepo from "../repositories/sessions.repo.js";
import { getInstanceSettings } from "../repositories/instance-settings.repo.js";

export const SESSION_COOKIE_NAME = "manifold_session";

/** Longer absolute ceiling for "remember me" sessions; idle timeout still applies on top. */
const REMEMBER_ME_ABSOLUTE_DAYS = 30;

export interface CreateSessionOptions {
  rememberMe?: boolean;
  deviceLabel?: string | null;
}

async function idleTimeoutMinutes(db: AppDb): Promise<number> {
  const settings = await getInstanceSettings(db, null);
  return settings?.session_idle_timeout_minutes ?? 30;
}

function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

/** DB-backed session record (system-design.md §6) — not a stateless JWT. */
export async function createSession(
  db: AppDb,
  userId: string,
  opts: CreateSessionOptions = {},
): Promise<sessionsRepo.SessionRow> {
  const now = new Date();
  const minutes = await idleTimeoutMinutes(db);
  const row: sessionsRepo.SessionRow = {
    id: randomUUID(),
    user_id: userId,
    created_at: now.toISOString(),
    last_active_at: now.toISOString(),
    idle_expires_at: addMinutes(now, minutes).toISOString(),
    device_label: opts.deviceLabel ?? null,
    remember_me: opts.rememberMe ?? false,
    revoked_at: null,
  };
  await sessionsRepo.insertSession(db, row);
  return row;
}

/**
 * Resolves a session cookie value to its (still-valid) session row,
 * recomputing `idle_expires_at` on every authenticated request — a revoked
 * or idle-expired session is rejected immediately (§6).
 */
export async function resolveSession(
  db: AppDb,
  sessionId: string,
): Promise<sessionsRepo.SessionRow | null> {
  const row = await sessionsRepo.getSessionById(db, sessionId);
  if (!row) return null;
  if (row.revoked_at !== null) return null;

  const now = new Date();
  if (new Date(row.idle_expires_at).getTime() < now.getTime()) return null;

  if (row.remember_me) {
    const absoluteCeiling =
      new Date(row.created_at).getTime() + REMEMBER_ME_ABSOLUTE_DAYS * 86_400_000;
    if (now.getTime() > absoluteCeiling) return null;
  }

  const minutes = await idleTimeoutMinutes(db);
  const idleExpiresAt = addMinutes(now, minutes).toISOString();
  await sessionsRepo.touchSession(db, sessionId, {
    last_active_at: now.toISOString(),
    idle_expires_at: idleExpiresAt,
  });
  return { ...row, last_active_at: now.toISOString(), idle_expires_at: idleExpiresAt };
}

export async function revokeSession(db: AppDb, sessionId: string): Promise<void> {
  await sessionsRepo.revokeSession(db, sessionId, new Date().toISOString());
}
