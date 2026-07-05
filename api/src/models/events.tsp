import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

/** Ground truth: models/event.py — the only 3 event_type values written anywhere in the
 * domain layer. */
enum EventType {
  transaction_detected,
  debit_predicted,
  identity_merged,
}

enum EventSourceType {
  observed,
  predicted,
}

model Event {
  id: string;
  account_id?: string;
  user_id: string;
  event_type: EventType;
  source_type?: EventSourceType;
  occurred_at?: utcDateTime;
  recorded_at?: utcDateTime;
  confidence?: float64;
  explanation?: string;
  payload?: Record<unknown>;
}
