import { eq } from "drizzle-orm";
import type { SqliteDb } from "../db/sqlite-client.js";
import { balanceSnapshot } from "../../drizzle/schema.sqlite.js";
import { decryptField, encryptField } from "../crypto/field-encryption.js";

export interface BalanceSnapshotPlaintext {
  id: string;
  account_id: string;
  balance: number;
  currency: string;
  as_of: string;
  sync_run_id: string | null;
}

export async function insertBalanceSnapshot(
  db: SqliteDb,
  dek: Buffer,
  snapshot: BalanceSnapshotPlaintext,
): Promise<void> {
  await db.insert(balanceSnapshot).values({
    id: snapshot.id,
    account_id: snapshot.account_id,
    balance_ciphertext: encryptField(dek, String(snapshot.balance)),
    currency: snapshot.currency,
    as_of: snapshot.as_of,
    sync_run_id: snapshot.sync_run_id,
  });
}

export async function getBalanceSnapshotsByAccount(
  db: SqliteDb,
  dek: Buffer,
  accountId: string,
): Promise<BalanceSnapshotPlaintext[]> {
  const rows = await db
    .select()
    .from(balanceSnapshot)
    .where(eq(balanceSnapshot.account_id, accountId));
  return (rows as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    account_id: row.account_id as string,
    balance: Number(decryptField(dek, row.balance_ciphertext as string)),
    currency: row.currency as string,
    as_of: row.as_of as string,
    sync_run_id: (row.sync_run_id as string | null) ?? null,
  }));
}
