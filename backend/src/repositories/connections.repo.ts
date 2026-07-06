import { eq } from "drizzle-orm";
import type { SqliteDb } from "../db/sqlite-client.js";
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
  db: SqliteDb,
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

export async function getConnectionById(
  db: SqliteDb,
  dek: Buffer,
  id: string,
): Promise<ConnectionPlaintext | undefined> {
  const rows = await db.select().from(connection).where(eq(connection.id, id));
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return undefined;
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
