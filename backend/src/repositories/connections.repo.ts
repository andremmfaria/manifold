import { eq } from "drizzle-orm";
import type { AppDb } from "../db/index.js";
import { connection } from "../../drizzle/schema.sqlite.js";
import { decryptField, encryptField } from "../crypto/field-encryption.js";

export interface ConnectionPlaintext {
  id: string;
  user_id: string;
  provider: "json_import" | "truelayer";
  display_name: string;
  status: "connected" | "reauth_required" | "error" | "disconnected";
  /** OAuth tokens / import auth secrets — plaintext in memory only, ciphertext at rest. */
  credentials: string | null;
  consent_scopes: string[];
  created_at: string;
  last_sync_at: string | null;
}

export async function insertConnection(
  db: AppDb,
  dek: Buffer,
  conn: ConnectionPlaintext,
): Promise<void> {
  await db.insert(connection).values({
    id: conn.id,
    user_id: conn.user_id,
    provider: conn.provider,
    display_name: conn.display_name,
    status: conn.status,
    credentials_ciphertext: conn.credentials === null ? null : encryptField(dek, conn.credentials),
    consent_scopes_json: JSON.stringify(conn.consent_scopes),
    created_at: conn.created_at,
    last_sync_at: conn.last_sync_at,
  });
}

function rowToPlaintext(row: Record<string, unknown>, dek: Buffer): ConnectionPlaintext {
  return {
    id: row.id as string,
    user_id: row.user_id as string,
    provider: row.provider as "json_import" | "truelayer",
    display_name: row.display_name as string,
    status: row.status as "connected" | "reauth_required" | "error" | "disconnected",
    credentials: row.credentials_ciphertext
      ? decryptField(dek, row.credentials_ciphertext as string)
      : null,
    consent_scopes: JSON.parse(row.consent_scopes_json as string) as string[],
    created_at: row.created_at as string,
    last_sync_at: (row.last_sync_at as string | null) ?? null,
  };
}

export async function getConnectionById(
  db: AppDb,
  dek: Buffer,
  id: string,
): Promise<ConnectionPlaintext | undefined> {
  const rows = await db.select().from(connection).where(eq(connection.id, id));
  const row = rows[0] as Record<string, unknown> | undefined;
  return row ? rowToPlaintext(row, dek) : undefined;
}

/** No DEK needed — `user_id` is a plaintext column. Lets the sync job resolve
 * the owner's DEK *before* it needs to decrypt `credentials_ciphertext`. */
export async function getConnectionOwnerId(db: AppDb, id: string): Promise<string | undefined> {
  const rows = await db
    .select({ user_id: connection.user_id })
    .from(connection)
    .where(eq(connection.id, id));
  return (rows[0] as { user_id: string } | undefined)?.user_id;
}

export async function listConnectionsByUser(
  db: AppDb,
  dek: Buffer,
  userId: string,
): Promise<ConnectionPlaintext[]> {
  const rows = await db.select().from(connection).where(eq(connection.user_id, userId));
  return (rows as Record<string, unknown>[]).map((row) => rowToPlaintext(row, dek));
}

export async function deleteConnection(db: AppDb, id: string): Promise<void> {
  await db.delete(connection).where(eq(connection.id, id));
}

export async function updateConnectionAfterSync(
  db: AppDb,
  id: string,
  fields: { last_sync_at: string; status: ConnectionPlaintext["status"] },
): Promise<void> {
  await db
    .update(connection)
    .set({ last_sync_at: fields.last_sync_at, status: fields.status })
    .where(eq(connection.id, id));
}
