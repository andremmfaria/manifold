import { eq } from "drizzle-orm";
import type { SqliteDb } from "../db/sqlite-client.js";
import { instanceSettings } from "../../drizzle/schema.sqlite.js";
import { decryptField, encryptField } from "../crypto/field-encryption.js";

export const SINGLETON_ID = "singleton";

export interface ProviderCredentials {
  truelayer?: { client_id: string; client_secret: string };
}

export interface InstanceSettingsRow {
  id: string;
  instance_name: string;
  session_idle_timeout_minutes: number;
  password_policy: unknown;
  provider_credentials: ProviderCredentials | null;
  bootstrapped_at: string | null;
  dek_ciphertext: string | null;
  dek_wrap_version: number | null;
}

export async function insertInstanceSettings(
  db: SqliteDb,
  row: Omit<InstanceSettingsRow, "provider_credentials"> & {
    provider_credentials: ProviderCredentials | null;
    dek: Buffer | null;
  },
): Promise<void> {
  await db.insert(instanceSettings).values({
    id: row.id,
    instance_name: row.instance_name,
    session_idle_timeout_minutes: row.session_idle_timeout_minutes,
    password_policy_json: JSON.stringify(row.password_policy),
    provider_credentials_ciphertext:
      row.provider_credentials === null || row.dek === null
        ? null
        : encryptField(row.dek, JSON.stringify(row.provider_credentials)),
    bootstrapped_at: row.bootstrapped_at,
    dek_ciphertext: row.dek_ciphertext,
    dek_wrap_version: row.dek_wrap_version,
  });
}

export async function getInstanceSettings(
  db: SqliteDb,
  dek: Buffer | null,
): Promise<InstanceSettingsRow | undefined> {
  const rows = await db
    .select()
    .from(instanceSettings)
    .where(eq(instanceSettings.id, SINGLETON_ID));
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return undefined;
  const providerCredsCiphertext = row.provider_credentials_ciphertext as string | null;
  return {
    id: row.id as string,
    instance_name: row.instance_name as string,
    session_idle_timeout_minutes: row.session_idle_timeout_minutes as number,
    password_policy: JSON.parse(row.password_policy_json as string),
    provider_credentials:
      providerCredsCiphertext && dek
        ? (JSON.parse(decryptField(dek, providerCredsCiphertext)) as ProviderCredentials)
        : null,
    bootstrapped_at: (row.bootstrapped_at as string | null) ?? null,
    dek_ciphertext: (row.dek_ciphertext as string | null) ?? null,
    dek_wrap_version: (row.dek_wrap_version as number | null) ?? null,
  };
}
