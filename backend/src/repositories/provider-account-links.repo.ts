import { and, eq } from "drizzle-orm";
import type { AppDb } from "../db/index.js";
import { providerAccountLink } from "../../drizzle/schema.sqlite.js";

export interface ProviderAccountLinkRow {
  id: string;
  account_id: string;
  connection_id: string;
  provider_account_ref: string;
  masked_identifier: string | null;
  first_seen_at: string;
}

function rowFromRecord(row: Record<string, unknown>): ProviderAccountLinkRow {
  return {
    id: row.id as string,
    account_id: row.account_id as string,
    connection_id: row.connection_id as string,
    provider_account_ref: row.provider_account_ref as string,
    masked_identifier: (row.masked_identifier as string | null) ?? null,
    first_seen_at: row.first_seen_at as string,
  };
}

export async function insertProviderAccountLink(
  db: AppDb,
  row: ProviderAccountLinkRow,
): Promise<void> {
  await db.insert(providerAccountLink).values(row);
}

/** Idempotency anchor for re-sync: one link per (connection, provider_account_ref). */
export async function getLinkByConnectionAndRef(
  db: AppDb,
  connectionId: string,
  providerAccountRef: string,
): Promise<ProviderAccountLinkRow | undefined> {
  const rows = await db
    .select()
    .from(providerAccountLink)
    .where(
      and(
        eq(providerAccountLink.connection_id, connectionId),
        eq(providerAccountLink.provider_account_ref, providerAccountRef),
      ),
    );
  const row = rows[0] as Record<string, unknown> | undefined;
  return row ? rowFromRecord(row) : undefined;
}
