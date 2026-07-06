import { eq } from "drizzle-orm";
import type { AppDb } from "../db/index.js";
import { user } from "../../drizzle/schema.sqlite.js";

/** `user` has no §8 ciphertext fields of its own besides the DEK envelope
 * (dek_ciphertext is itself already a wrapped-key ciphertext, not a
 * field-encryption target) — still routed through a repo so routes never
 * import the raw schema module (ESLint no-restricted-imports rule). */
export interface UserRow {
  id: string;
  name: string;
  email: string;
  password_hash: string | null;
  is_admin: boolean;
  is_active: boolean;
  dek_ciphertext: string;
  dek_wrap_version: number;
  created_at: string;
}

/** Wire-shape projection — never includes password_hash or DEK fields (system-design.md §8). */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  is_admin: boolean;
  is_active: boolean;
  created_at: string;
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    is_admin: row.is_admin,
    is_active: row.is_active,
    created_at: row.created_at,
  };
}

export async function insertUser(db: AppDb, row: UserRow): Promise<void> {
  await db.insert(user).values(row);
}

function rowFromRecord(row: Record<string, unknown>): UserRow {
  return {
    id: row.id as string,
    name: row.name as string,
    email: row.email as string,
    password_hash: (row.password_hash as string | null) ?? null,
    is_admin: row.is_admin as boolean,
    is_active: row.is_active as boolean,
    dek_ciphertext: row.dek_ciphertext as string,
    dek_wrap_version: row.dek_wrap_version as number,
    created_at: row.created_at as string,
  };
}

export async function getUserById(db: AppDb, id: string): Promise<UserRow | undefined> {
  const rows = await db.select().from(user).where(eq(user.id, id));
  const row = rows[0] as Record<string, unknown> | undefined;
  return row ? rowFromRecord(row) : undefined;
}

export async function getUserByEmail(db: AppDb, email: string): Promise<UserRow | undefined> {
  const rows = await db.select().from(user).where(eq(user.email, email));
  const row = rows[0] as Record<string, unknown> | undefined;
  return row ? rowFromRecord(row) : undefined;
}

export async function listAllUsers(db: AppDb): Promise<UserRow[]> {
  const rows = await db.select().from(user);
  return (rows as Record<string, unknown>[]).map(rowFromRecord);
}

export async function countUsers(db: AppDb): Promise<number> {
  const rows = await db.select().from(user);
  return rows.length;
}

export async function countActiveAdmins(db: AppDb): Promise<number> {
  const rows = await db.select().from(user);
  return (rows as Record<string, unknown>[]).filter((r) => r.is_admin && r.is_active).length;
}

export async function updateUser(
  db: AppDb,
  id: string,
  patch: Partial<Pick<UserRow, "name" | "is_admin" | "is_active">>,
): Promise<void> {
  await db.update(user).set(patch).where(eq(user.id, id));
}
