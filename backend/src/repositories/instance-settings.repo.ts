import { and, eq, isNull } from "drizzle-orm";
import type { AppDb } from "../db/index.js";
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
  db: AppDb,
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

/**
 * Idempotently creates the singleton row (id='singleton', not yet
 * bootstrapped) if it doesn't already exist — called once at server
 * startup, before any request is served.
 */
export async function ensureInstanceSettingsRow(db: AppDb): Promise<void> {
  const existing = await db
    .select({ id: instanceSettings.id })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, SINGLETON_ID));
  if (existing.length > 0) return;

  await db.insert(instanceSettings).values({
    id: SINGLETON_ID,
    instance_name: "Manifold",
    session_idle_timeout_minutes: 30,
    password_policy_json: JSON.stringify({
      min_length: 12,
      require_uppercase: true,
      require_number: true,
      require_symbol: false,
    }),
    provider_credentials_ciphertext: null,
    bootstrapped_at: null,
    dek_ciphertext: null,
    dek_wrap_version: null,
  });
}

/**
 * Atomic conditional claim on the bootstrap gate (Milestone 3, plan Risk
 * "Bootstrap race condition"): `UPDATE ... WHERE bootstrapped_at IS NULL`,
 * checked by affected-row-count — never a check-then-insert race. Returns
 * `true` iff *this* call is the one that won the race.
 */
export async function tryClaimBootstrap(
  db: AppDb,
  bootstrappedAt: string,
  dek: { dekCiphertext: string; dekWrapVersion: number },
): Promise<boolean> {
  const result = (await db
    .update(instanceSettings)
    .set({
      bootstrapped_at: bootstrappedAt,
      dek_ciphertext: dek.dekCiphertext,
      dek_wrap_version: dek.dekWrapVersion,
    })
    .where(
      and(eq(instanceSettings.id, SINGLETON_ID), isNull(instanceSettings.bootstrapped_at)),
    )) as {
    changes: number;
  };
  return result.changes === 1;
}

export async function updateInstanceSettingsFields(
  db: AppDb,
  patch: {
    instance_name?: string;
    session_idle_timeout_minutes?: number;
    password_policy?: unknown;
  },
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (patch.instance_name !== undefined) set.instance_name = patch.instance_name;
  if (patch.session_idle_timeout_minutes !== undefined) {
    set.session_idle_timeout_minutes = patch.session_idle_timeout_minutes;
  }
  if (patch.password_policy !== undefined) {
    set.password_policy_json = JSON.stringify(patch.password_policy);
  }
  if (Object.keys(set).length === 0) return;
  await db.update(instanceSettings).set(set).where(eq(instanceSettings.id, SINGLETON_ID));
}

/**
 * Merges a single provider's credentials into the encrypted
 * `provider_credentials` blob (system-design.md §8 — instance-level, never
 * plain application config). Never returns the credentials themselves —
 * callers map to `ProviderConfigStatus { provider, configured }` only.
 */
export async function updateProviderCredentials(
  db: AppDb,
  dek: Buffer,
  patch: { provider: keyof ProviderCredentials; client_id?: string; client_secret?: string },
): Promise<void> {
  const current = await getInstanceSettings(db, dek);
  const existing = current?.provider_credentials ?? {};
  const existingForProvider = existing[patch.provider] ?? { client_id: "", client_secret: "" };
  const merged: ProviderCredentials = {
    ...existing,
    [patch.provider]: {
      client_id: patch.client_id ?? existingForProvider.client_id,
      client_secret: patch.client_secret ?? existingForProvider.client_secret,
    },
  };
  await db
    .update(instanceSettings)
    .set({ provider_credentials_ciphertext: encryptField(dek, JSON.stringify(merged)) })
    .where(eq(instanceSettings.id, SINGLETON_ID));
}

export async function getInstanceSettings(
  db: AppDb,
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
