import { eq } from "drizzle-orm";
import type { AppDb } from "../db/index.js";
import { account } from "../../drizzle/schema.sqlite.js";

export interface AccountRow {
  id: string;
  user_id: string;
  name: string;
  type: "current" | "savings" | "credit";
  currency: string;
  status: "connected" | "reauth_required" | "error" | "disconnected";
  created_at: string;
}

function rowFromRecord(row: Record<string, unknown>): AccountRow {
  return {
    id: row.id as string,
    user_id: row.user_id as string,
    name: row.name as string,
    type: row.type as AccountRow["type"],
    currency: row.currency as string,
    status: row.status as AccountRow["status"],
    created_at: row.created_at as string,
  };
}

export async function insertAccount(db: AppDb, row: AccountRow): Promise<void> {
  await db.insert(account).values(row);
}

export async function getAccountById(db: AppDb, id: string): Promise<AccountRow | undefined> {
  const rows = await db.select().from(account).where(eq(account.id, id));
  const row = rows[0] as Record<string, unknown> | undefined;
  return row ? rowFromRecord(row) : undefined;
}

export async function listAccountsByUser(db: AppDb, userId: string): Promise<AccountRow[]> {
  const rows = await db.select().from(account).where(eq(account.user_id, userId));
  return (rows as Record<string, unknown>[]).map(rowFromRecord);
}
