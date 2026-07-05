import "@typespec/http";
import "./accounts.tsp";
import "./events.tsp";

using TypeSpec.Http;

namespace Manifold;

model RecentEventItem {
  event_type: EventType;
  source_type?: EventSourceType;
  account_id?: string;
  occurred_at?: utcDateTime;
  /** CONTRACT DECISION (plan §8 Phase D): `Event` has no `connection_id` column — the handler
   * derives it by joining through the event's account to `account.provider_connection_id`.
   * Kept as a derived DTO field, not a schema addition (slice-2 finding 12). */
  connection_id?: string;
}

model UpcomingDebitItem {
  profile_id: string;
  label?: string;
  next_predicted_at?: utcDateTime;
  amount_mean?: DecimalString;
  confidence?: float64;
}

model DashboardSummary {
  /** NOTE: this is a plain COUNT of the caller's accounts, not a balance — the Python FE
   * currently money-formats it as one (slice-2 finding 10), which is the reason `total_balance`
   * below exists as a real balance figure. */
  accounts_total: int32;
  active_alarms_count: int32;
  last_sync_at?: utcDateTime;
  recent_events: RecentEventItem[];
  upcoming_debits: UpcomingDebitItem[];

  /** EXTENSION beyond Python parity (plan §8 Phase D, R-c): a literal decimal-string sum when
   * every account shares one currency; when multiple currencies are present in the caller's
   * scope, a per-currency subtotal MAP instead of one FX-converted figure — this contract does
   * not introduce an FX-rate source (see plan §10 Out of Scope), so a mixed-currency caller
   * gets `{"GBP": "1234.56", "USD": "89.00"}` rather than a single converted total. */
  total_balance: DecimalString | Record<DecimalString>;

  /** EXTENSION beyond Python parity (plan §8 Phase D, R-c): count of transactions
   * booked/created in the trailing 24 hours across the caller's accessible scope. */
  activity_24h: int32;
}
