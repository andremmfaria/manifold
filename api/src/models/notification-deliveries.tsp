import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

/** Ground truth spot-check: notifiers.py's handler builds a dict including `request_payload`
 * and `response_detail`, but the actual `NotificationDeliveryResponse` pydantic schema
 * (schemas/notification_deliveries.py) declares neither field — FastAPI's `response_model`
 * silently drops them from the wire response regardless of what the handler dict contains.
 * This model matches the real wire shape (the pydantic schema), not the handler's dict. */
model NotificationDelivery {
  id: string;
  alarm_firing_event_id?: string;
  notifier_id?: string;
  user_id?: string;
  notification_type: string;
  status: string;
  attempt_count: int32;
  rendered_subject?: string;
  rendered_body?: string;
  error_message?: string;
  created_at: utcDateTime;
  first_attempted_at?: utcDateTime;
  last_attempted_at?: utcDateTime;
  delivered_at?: utcDateTime;
}

model NotificationDeliveryList {
  items: NotificationDelivery[];
  total: int32;
  page: int32;
  page_size: int32;
}
