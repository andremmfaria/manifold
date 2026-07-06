import { eq } from "drizzle-orm";
import type { AppDb } from "../db/index.js";
import { session } from "../../drizzle/schema.sqlite.js";

export interface SessionRow {
  id: string;
  user_id: string;
  created_at: string;
  last_active_at: string;
  idle_expires_at: string;
  device_label: string | null;
  remember_me: boolean;
  revoked_at: string | null;
}

export async function insertSession(db: AppDb, row: SessionRow): Promise<void> {
  await db.insert(session).values(row);
}

function rowFromRecord(row: Record<string, unknown>): SessionRow {
  return {
    id: row.id as string,
    user_id: row.user_id as string,
    created_at: row.created_at as string,
    last_active_at: row.last_active_at as string,
    idle_expires_at: row.idle_expires_at as string,
    device_label: (row.device_label as string | null) ?? null,
    remember_me: row.remember_me as boolean,
    revoked_at: (row.revoked_at as string | null) ?? null,
  };
}

export async function getSessionById(db: AppDb, id: string): Promise<SessionRow | undefined> {
  const rows = await db.select().from(session).where(eq(session.id, id));
  const row = rows[0] as Record<string, unknown> | undefined;
  return row ? rowFromRecord(row) : undefined;
}

export async function touchSession(
  db: AppDb,
  id: string,
  fields: { last_active_at: string; idle_expires_at: string },
): Promise<void> {
  await db.update(session).set(fields).where(eq(session.id, id));
}

export async function revokeSession(db: AppDb, id: string, revokedAt: string): Promise<void> {
  await db.update(session).set({ revoked_at: revokedAt }).where(eq(session.id, id));
}
