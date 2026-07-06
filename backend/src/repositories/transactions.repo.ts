import { eq } from "drizzle-orm";
import type { SqliteDb } from "../db/sqlite-client.js";
import { transaction } from "../../drizzle/schema.sqlite.js";
import { decryptField, encryptField } from "../crypto/field-encryption.js";

/**
 * The only code path allowed to read/write `transaction.*_ciphertext`
 * columns (system-design.md §8) — route handlers never touch the raw
 * schema module directly (enforced by an ESLint restricted-import rule).
 * Every encrypt/decrypt happens here, keyed by the owning user's DEK.
 */
export interface TransactionPlaintext {
  id: string;
  account_id: string;
  provider_ref: string;
  posted_at: string;
  merchant: string | null;
  description: string | null;
  amount: number;
  currency: string;
  category: string | null;
  status: "PENDING" | "SETTLED";
  raw_payload: string | null;
  created_at: string;
}

export async function insertTransaction(
  db: SqliteDb,
  dek: Buffer,
  tx: TransactionPlaintext,
): Promise<void> {
  await db.insert(transaction).values({
    id: tx.id,
    account_id: tx.account_id,
    provider_ref: tx.provider_ref,
    posted_at: tx.posted_at,
    merchant_ciphertext: tx.merchant === null ? null : encryptField(dek, tx.merchant),
    description_ciphertext: tx.description === null ? null : encryptField(dek, tx.description),
    amount_ciphertext: encryptField(dek, String(tx.amount)),
    currency: tx.currency,
    category: tx.category,
    status: tx.status,
    raw_payload_ciphertext: tx.raw_payload === null ? null : encryptField(dek, tx.raw_payload),
    created_at: tx.created_at,
  });
}

export async function getTransactionById(
  db: SqliteDb,
  dek: Buffer,
  id: string,
): Promise<TransactionPlaintext | undefined> {
  const rows = await db.select().from(transaction).where(eq(transaction.id, id));
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return undefined;
  return {
    id: row.id as string,
    account_id: row.account_id as string,
    provider_ref: row.provider_ref as string,
    posted_at: row.posted_at as string,
    merchant: row.merchant_ciphertext ? decryptField(dek, row.merchant_ciphertext as string) : null,
    description: row.description_ciphertext
      ? decryptField(dek, row.description_ciphertext as string)
      : null,
    amount: Number(decryptField(dek, row.amount_ciphertext as string)),
    currency: row.currency as string,
    category: (row.category as string | null) ?? null,
    status: row.status as "PENDING" | "SETTLED",
    raw_payload: row.raw_payload_ciphertext
      ? decryptField(dek, row.raw_payload_ciphertext as string)
      : null,
    created_at: row.created_at as string,
  };
}

/** Raw-row accessor for tests only — asserts ciphertext columns never hold plaintext. */
export async function getRawTransactionRowForTest(
  db: SqliteDb,
  id: string,
): Promise<Record<string, unknown> | undefined> {
  const rows = await db.select().from(transaction).where(eq(transaction.id, id));
  return rows[0] as Record<string, unknown> | undefined;
}
