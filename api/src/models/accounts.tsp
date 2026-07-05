import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

/** Every monetary amount in this API is a decimal STRING (Python serializes `Decimal` via
 * `str()`), never a JSON number — this preserves exact precision and trailing zeros
 * (e.g. `"10.50"` stays `"10.50"`) instead of losing them to float coercion. */
alias DecimalString = string;

model Account {
  id: string;
  user_id: string;
  provider_connection_id: string;
  provider_account_id: string;
  account_type: string;
  currency: string;
  display_name?: string;
  iban?: string;
  sort_code?: string;
  account_number?: string;
  identity_id?: string;
  is_active: boolean;
  current_balance?: DecimalString;
  balance_currency?: string;
  created_at: utcDateTime;
  updated_at: utcDateTime;
}

model AccountList {
  items: Account[];
  total: int32;
  page: int32;
  page_size: int32;
}

model Balance {
  id: string;
  account_id?: string;
  card_id?: string;
  available?: DecimalString;
  current?: DecimalString;
  currency?: string;
  overdraft?: DecimalString;
  credit_limit?: DecimalString;
  as_of?: utcDateTime;
  recorded_at: utcDateTime;
  created_at: utcDateTime;
}

model PendingTransaction {
  id: string;
  account_id: string;
  provider_transaction_id?: string;
  amount?: DecimalString;
  currency?: string;
  description?: string;
  merchant_name?: string;
  /** Raw provider-supplied date string — not necessarily normalized to a specific format. */
  transaction_date?: string;
  created_at: utcDateTime;
}
