import type { AccountData, BalanceData, TransactionData } from "../types.js";

/** Node port of `manifold.providers.json_provider.mappers`. `mapping` is the connection's
 *  user-configurable field-name overrides (`connection.config.mapping`), keys stay snake_case to
 *  match whatever the JSON source/contract already calls these fields -- this is user-facing
 *  config, not an ORM column name. */
type Json = Record<string, unknown>;
type Mapping = Record<string, unknown>;

function get(payload: Json, key: unknown, fallback?: unknown): unknown {
  const k = String(key ?? "");
  return k in payload ? payload[k] : fallback;
}

export function mapAccount(payload: Json, mapping: Mapping): AccountData {
  return {
    providerAccountId: String(get(payload, mapping.account_id ?? "id")),
    accountType: String(get(payload, mapping.account_type ?? "type", "current")),
    currency: String(get(payload, mapping.currency ?? "currency", "GBP")),
    displayName: (get(payload, mapping.display_name ?? "name") as string | undefined) ?? null,
    iban: (get(payload, mapping.iban ?? "iban") as string | undefined) ?? null,
    sortCode: (get(payload, mapping.sort_code ?? "sort_code") as string | undefined) ?? null,
    accountNumber:
      (get(payload, mapping.account_number ?? "account_number") as string | undefined) ?? null,
    rawPayload: {},
  };
}

export function mapBalance(payload: Json, mapping: Mapping): BalanceData {
  const current = get(payload, mapping.balance ?? "balance", get(payload, "current"));
  const available = get(payload, mapping.available ?? "available", current);
  return {
    accountId: String(get(payload, mapping.account_id ?? "id")),
    available: current !== undefined && current !== null ? String(available) : null,
    current: current !== undefined && current !== null ? String(current) : null,
    currency: String(get(payload, mapping.currency ?? "currency", "GBP")),
    rawPayload: {},
  };
}

export function mapTransaction(payload: Json, mapping: Mapping): TransactionData {
  const amount = String(get(payload, mapping.amount ?? "amount", 0));
  const isCredit = !amount.startsWith("-");
  const balanceField = get(payload, mapping.balance ?? "balance");
  return {
    providerTransactionId: String(
      get(payload, mapping.transaction_id ?? "txn_id", get(payload, "id")),
    ),
    amount,
    currency: String(get(payload, mapping.currency ?? "currency", "GBP")),
    transactionType: isCredit ? "credit" : "debit",
    description: (get(payload, mapping.description ?? "description") as string | undefined) ?? null,
    transactionDate: String(get(payload, mapping.date ?? "posted_at", get(payload, "date", ""))),
    runningBalance:
      balanceField !== undefined && balanceField !== null ? String(balanceField) : null,
    rawPayload: payload,
  };
}
