import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

enum AlarmStatus {
  active,
  paused,
  archived,
}

/** state_machine.py states — exactly these 5, no others. */
enum AlarmState {
  ok,
  pending,
  firing,
  resolved,
  muted,
}

model AlarmCreateRequest {
  name: string;
  /** Condition tree (AND/OR/NOT + predicate leaves) — see alarm_engine/evaluator.py. Free-form
   * JSON at the contract level; shape is validated by domain logic, not the HTTP layer. */
  condition: Record<unknown>;
  account_ids: string[];
  notifier_ids: string[] = #[];
  repeat_count: int32 = 1;
  /** Stored/returned by the API but confirmed DEAD in the evaluation engine (alarm_evaluator.py)
   * — accepted for parity with the Python schema, not because it has any runtime effect. */
  for_duration_minutes: int32 = 0;
  cooldown_minutes: int32 = 60;
  notify_on_resolve: boolean = false;
}

model AlarmUpdateRequest {
  name?: string;
  condition?: Record<unknown>;
  account_ids?: string[];
  notifier_ids?: string[];
  repeat_count?: int32;
  for_duration_minutes?: int32;
  cooldown_minutes?: int32;
  notify_on_resolve?: boolean;
  status?: AlarmStatus;
}

model MuteRequest {
  /** ISO-8601 datetime string; must include an explicit UTC offset (a naive value is a 422). */
  mute_until: string;
}

model Alarm {
  id: string;
  user_id: string;
  name: string;
  condition?: Record<unknown>;
  condition_version: int32;
  status: AlarmStatus;
  repeat_count: int32;
  for_duration_minutes: int32;
  cooldown_minutes: int32;
  notify_on_resolve: boolean;
  account_ids: string[];
  notifier_ids: string[];
  state: AlarmState;
  mute_until?: utcDateTime;
  last_evaluated_at?: utcDateTime;
  last_fired_at?: utcDateTime;
  created_at: utcDateTime;
  updated_at: utcDateTime;
}

model AlarmList {
  items: Alarm[];
  total: int32;
  page: int32;
  page_size: int32;
}

model AlarmEvaluationHistoryItem {
  id: string;
  evaluated_at: utcDateTime;
  result: boolean;
  previous_state?: AlarmState;
  new_state?: AlarmState;
  explanation?: string;
  created_at: utcDateTime;
}

model AlarmEvaluationHistoryResponse {
  items: AlarmEvaluationHistoryItem[];
  total: int32;
  page: int32;
  page_size: int32;
}

model AlarmFiringEventItem {
  id: string;
  alarm_id: string;
  fired_at?: utcDateTime;
  resolved_at?: utcDateTime;
  explanation?: string;
  notifications_sent: int32;
  created_at: utcDateTime;
}

model AlarmFiringEventResponse {
  items: AlarmFiringEventItem[];
  total: int32;
  page: int32;
  page_size: int32;
}
