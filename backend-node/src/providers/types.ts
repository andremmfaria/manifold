/**
 * Node port of `manifold.providers.types` (`backend/src/manifold/providers/types.py`) -- the DTO
 * shapes every provider adapter produces/consumes. Amounts are decimal STRINGS, never `number` or
 * a fresh `decimal.js` `Decimal`, for the same byte-exact-fingerprint reasons documented in
 * `domain/transaction-fingerprint.ts` and `crypto/encrypted-types.ts`'s `EncryptedDecimalType`
 * doc comment: Python's `Decimal` preserves trailing zeros through `str()`, decimal.js does not at
 * parse time -- so provider payloads must be threaded through as strings unchanged.
 */

export interface ProviderConnectionContext {
  id: string;
  userId: string;
  providerType: string;
  credentials: Record<string, unknown>;
  config: Record<string, unknown>;
}

export interface AccountData {
  providerAccountId: string;
  accountType: string;
  currency: string;
  displayName?: string | null;
  iban?: string | null;
  sortCode?: string | null;
  accountNumber?: string | null;
  rawPayload: Record<string, unknown>;
}

export interface BalanceData {
  accountId: string;
  available: string | null;
  current: string | null;
  currency: string;
  overdraft?: string | null;
  creditLimit?: string | null;
  asOf?: Date | null;
  rawPayload: Record<string, unknown>;
}

export interface TransactionData {
  providerTransactionId: string;
  amount: string;
  currency: string;
  transactionType: string;
  transactionCategory?: string | null;
  description?: string | null;
  merchantName?: string | null;
  merchantCategory?: string | null;
  transactionDate: string;
  settledDate?: string | null;
  runningBalance?: string | null;
  rawPayload: Record<string, unknown>;
}

export interface PendingTransactionData {
  providerTransactionId: string | null;
  amount: string | null;
  currency: string | null;
  description?: string | null;
  merchantName?: string | null;
  transactionDate?: string | null;
  rawPayload: Record<string, unknown>;
}

export interface CardData {
  providerCardId: string;
  accountProviderId?: string | null;
  displayName?: string | null;
  cardNetwork?: string | null;
  partialCardNumber?: string | null;
  currency?: string | null;
  creditLimit?: string | null;
  rawPayload: Record<string, unknown>;
}

export interface DirectDebitData {
  providerMandateId: string | null;
  name: string;
  status?: string | null;
  amount?: string | null;
  currency?: string | null;
  frequency?: string | null;
  reference?: string | null;
  lastPaymentDate?: string | null;
  nextPaymentDate?: string | null;
  nextPaymentAmount?: string | null;
  rawPayload: Record<string, unknown>;
}

export interface StandingOrderData {
  providerStandingOrderId: string | null;
  reference?: string | null;
  status?: string | null;
  currency?: string | null;
  frequency?: string | null;
  firstPaymentDate?: string | null;
  firstPaymentAmount?: string | null;
  nextPaymentDate?: string | null;
  nextPaymentAmount?: string | null;
  finalPaymentDate?: string | null;
  finalPaymentAmount?: string | null;
  previousPaymentDate?: string | null;
  previousPaymentAmount?: string | null;
  rawPayload: Record<string, unknown>;
}
