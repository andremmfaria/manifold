import { eq } from "drizzle-orm";
import type { AppDb } from "../db/index.js";
import { invite } from "../../drizzle/schema.sqlite.js";

export interface InviteRow {
  id: string;
  email: string;
  token_hash: string;
  invited_by: string;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
}

export async function insertInvite(db: AppDb, row: InviteRow): Promise<void> {
  await db.insert(invite).values(row);
}

function rowFromRecord(row: Record<string, unknown>): InviteRow {
  return {
    id: row.id as string,
    email: row.email as string,
    token_hash: row.token_hash as string,
    invited_by: row.invited_by as string,
    created_at: row.created_at as string,
    expires_at: row.expires_at as string,
    accepted_at: (row.accepted_at as string | null) ?? null,
  };
}

export async function getInviteByTokenHash(
  db: AppDb,
  tokenHash: string,
): Promise<InviteRow | undefined> {
  const rows = await db.select().from(invite).where(eq(invite.token_hash, tokenHash));
  const row = rows[0] as Record<string, unknown> | undefined;
  return row ? rowFromRecord(row) : undefined;
}

export async function markInviteAccepted(db: AppDb, id: string, acceptedAt: string): Promise<void> {
  await db.update(invite).set({ accepted_at: acceptedAt }).where(eq(invite.id, id));
}
