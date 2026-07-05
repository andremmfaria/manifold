import "@typespec/http";
import "./accounts.tsp";

using TypeSpec.Http;

namespace Manifold;

model Transaction {
  id: string;
  account_id?: string;
  card_id?: string;
  /** Only populated by the top-level `GET /transactions` listing (joined in from the account
   * row); the account-scoped and card-scoped nested listings leave this unset since the caller
   * already knows which account/card it asked for. */
  account_display_name?: string;
  provider_transaction_id?: string;
  status?: string;
  amount?: DecimalString;
  currency?: string;
  transaction_type?: string;
  transaction_category?: string;
  description?: string;
  merchant_name?: string;
  merchant_category?: string;
  transaction_date?: string;
  settled_date?: string;
  running_balance?: DecimalString;
  is_recurring_candidate?: boolean;
  recurrence_profile_id?: string;
  created_at: utcDateTime;
  updated_at?: utcDateTime;
  /** Item 2b (plan §9 OPEN ITEMS, Phase G finding): the raw provider payload backing this
   * transaction -- a real backend-node entity column (`entities/transactions.ts::rawPayload`)
   * that was never exposed by the contract until now. Powers the transaction-detail expandable
   * row (`frontend/src/features/transactions/TransactionTable.tsx`). Shape varies per provider,
   * same "opaque passthrough" convention as `EmailWebhookPayload`. */
  raw_payload?: Record<unknown>;
}
