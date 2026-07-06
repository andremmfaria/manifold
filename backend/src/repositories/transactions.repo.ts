import { and, eq, inArray } from "drizzle-orm";
import type { AppDb } from "../db/index.js";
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
  db: AppDb,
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
  db: AppDb,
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

/** No DEK needed — `account_id` is plaintext. Lets a route check ownership
 * *before* decrypting anything with a possibly-wrong-owner's DEK. */
export async function getTransactionAccountId(db: AppDb, id: string): Promise<string | undefined> {
  const rows = await db
    .select({ account_id: transaction.account_id })
    .from(transaction)
    .where(eq(transaction.id, id));
  return (rows[0] as { account_id: string } | undefined)?.account_id;
}

/** Raw-row accessor for tests only — asserts ciphertext columns never hold plaintext. */
export async function getRawTransactionRowForTest(
  db: AppDb,
  id: string,
): Promise<Record<string, unknown> | undefined> {
  const rows = await db.select().from(transaction).where(eq(transaction.id, id));
  return rows[0] as Record<string, unknown> | undefined;
}

/**
 * Idempotent sync upsert, keyed on the `(account_id, provider_ref)` unique
 * constraint (system-design.md §9 — re-running sync-now on identical input
 * must not duplicate rows).
 */
export async function upsertTransaction(
  db: AppDb,
  dek: Buffer,
  tx: TransactionPlaintext,
): Promise<void> {
  await db
    .insert(transaction)
    .values({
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
    })
    .onConflictDoNothing({ target: [transaction.account_id, transaction.provider_ref] });
}

export interface TransactionFilters {
  accountIds: string[];
  currency?: string;
  status?: "PENDING" | "SETTLED";
  dateFrom?: string;
  dateTo?: string;
  /** Free-text search over merchant/description — applied post-decrypt
   * (ciphertext columns can't be filtered in SQL, system-design.md §8). */
  q?: string;
}

/** Scoped list — caller passes the already-resolved set of account ids the actor may read. */
export async function listTransactionsScoped(
  db: AppDb,
  dek: Buffer,
  filters: TransactionFilters,
): Promise<TransactionPlaintext[]> {
  if (filters.accountIds.length === 0) return [];

  const conditions = [inArray(transaction.account_id, filters.accountIds)];
  if (filters.currency) conditions.push(eq(transaction.currency, filters.currency));
  if (filters.status) conditions.push(eq(transaction.status, filters.status));

  const rows = (await db
    .select()
    .from(transaction)
    .where(and(...conditions))) as Record<string, unknown>[];

  let results = rows.map((row) => ({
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
  }));

  if (filters.dateFrom) {
    results = results.filter((r) => r.posted_at >= filters.dateFrom!);
  }
  if (filters.dateTo) {
    results = results.filter((r) => r.posted_at <= filters.dateTo!);
  }
  if (filters.q) {
    const q = filters.q.toLowerCase();
    results = results.filter(
      (r) => r.merchant?.toLowerCase().includes(q) || r.description?.toLowerCase().includes(q),
    );
  }

  return results.sort((a, b) => (a.posted_at < b.posted_at ? 1 : -1));
}
