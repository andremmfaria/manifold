import type {
  AccountData,
  BalanceData,
  CardData,
  DirectDebitData,
  PendingTransactionData,
  StandingOrderData,
  TransactionData,
} from "../types.js";

/**
 * Node port of `manifold.providers.truelayer.mappers`. Amounts stay decimal STRINGS end to end --
 * `String(payload.amount)` (never `Number`), matching Python's `Decimal(str(payload.get("amount")))`
 * to the extent this port's downstream consumers need (byte-exact fingerprinting cares about the
 * *stored* string, which these mappers just pass through verbatim from the provider JSON).
 */

type Json = Record<string, unknown>;

function asOptString(value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : String(value);
}

function asAmountString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

export function mapAccount(payload: Json): AccountData {
  const accountNumber = (payload.account_number as Json) ?? {};
  return {
    providerAccountId: String(payload.account_id),
    accountType: String(payload.account_type ?? "account"),
    currency: String(payload.currency ?? "GBP"),
    displayName: asOptString(payload.display_name) ?? null,
    iban: asOptString(accountNumber.iban) ?? null,
    sortCode: asOptString(accountNumber.sort_code) ?? null,
    accountNumber: asOptString(accountNumber.number) ?? null,
    rawPayload: payload,
  };
}

export function mapBalance(accountId: string, payload: Json): BalanceData {
  return {
    accountId,
    available: asAmountString(payload.available),
    current: asAmountString(payload.current),
    currency: String(payload.currency ?? "GBP"),
    overdraft: asAmountString(payload.overdraft),
    creditLimit: asAmountString(payload.credit_limit),
    rawPayload: payload,
  };
}

export function mapTransaction(payload: Json): TransactionData {
  const amount = String(payload.amount ?? 0);
  const isCredit = !amount.startsWith("-");
  return {
    providerTransactionId: String(payload.transaction_id),
    amount,
    currency: String(payload.currency ?? "GBP"),
    transactionType: isCredit ? "credit" : "debit",
    transactionCategory: asOptString(payload.transaction_category) ?? null,
    description: asOptString(payload.description) ?? null,
    merchantName: asOptString(payload.merchant_name) ?? null,
    merchantCategory: asOptString(payload.merchant_category) ?? null,
    transactionDate: String(payload.timestamp ?? ""),
    settledDate: asOptString(payload.update_timestamp) ?? null,
    runningBalance: asAmountString(payload.running_balance),
    rawPayload: payload,
  };
}

export function mapPendingTransaction(payload: Json): PendingTransactionData {
  return {
    providerTransactionId: asOptString(payload.transaction_id) ?? null,
    amount: asAmountString(payload.amount ?? 0),
    currency: asOptString(payload.currency) ?? null,
    description: asOptString(payload.description) ?? null,
    merchantName: asOptString(payload.merchant_name) ?? null,
    transactionDate: asOptString(payload.timestamp) ?? null,
    rawPayload: payload,
  };
}

export function mapCard(payload: Json): CardData {
  return {
    providerCardId: String(payload.account_id),
    displayName: asOptString(payload.display_name) ?? null,
    cardNetwork: asOptString(payload.card_network) ?? null,
    partialCardNumber: asOptString(payload.partial_card_number) ?? null,
    currency: asOptString(payload.currency) ?? null,
    creditLimit: asAmountString(payload.credit_limit),
    rawPayload: payload,
  };
}

export function mapDirectDebit(payload: Json): DirectDebitData {
  return {
    providerMandateId: asOptString(payload.mandate_id) ?? null,
    name: String(payload.name ?? payload.merchant_name ?? "Direct debit"),
    status: asOptString(payload.status) ?? null,
    amount: asAmountString(payload.previous_payment_amount),
    currency: asOptString(payload.currency) ?? null,
    frequency: asOptString(payload.frequency) ?? null,
    reference: asOptString(payload.reference) ?? null,
    lastPaymentDate: asOptString(payload.previous_payment_timestamp) ?? null,
    nextPaymentDate: asOptString(payload.next_payment_date) ?? null,
    nextPaymentAmount: asAmountString(payload.next_payment_amount),
    rawPayload: payload,
  };
}

export function mapStandingOrder(payload: Json): StandingOrderData {
  return {
    providerStandingOrderId: asOptString(payload.standing_order_id) ?? null,
    reference: asOptString(payload.reference) ?? null,
    status: asOptString(payload.status) ?? null,
    currency: asOptString(payload.currency) ?? null,
    frequency: asOptString(payload.frequency) ?? null,
    firstPaymentDate: asOptString(payload.first_payment_date) ?? null,
    firstPaymentAmount: asAmountString(payload.first_payment_amount),
    nextPaymentDate: asOptString(payload.next_payment_date) ?? null,
    nextPaymentAmount: asAmountString(payload.next_payment_amount),
    finalPaymentDate: asOptString(payload.final_payment_date) ?? null,
    finalPaymentAmount: asAmountString(payload.final_payment_amount),
    previousPaymentDate: asOptString(payload.previous_payment_date) ?? null,
    previousPaymentAmount: asAmountString(payload.previous_payment_amount),
    rawPayload: payload,
  };
}
