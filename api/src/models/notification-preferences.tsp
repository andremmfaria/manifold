import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

/** Phase I.3 (plan §9 item 3): net-new resource, no Python/alembic counterpart. Personal
 * per-user toggles -- distinct from the existing notifiers resource, which configures shared
 * delivery CHANNELS, not per-user opt-in/opt-out. Storage + endpoint only: nothing in the
 * dispatcher reads these yet (see backend/src/entities/notification-preferences.ts). */
model NotificationPreferences {
  alarm_fires: boolean;
  large_transaction: boolean;
  sync_failures: boolean;
  weekly_summary: boolean;
  security_alerts: boolean;
  updated_at?: utcDateTime;
}

model NotificationPreferencesUpdateRequest {
  alarm_fires?: boolean;
  large_transaction?: boolean;
  sync_failures?: boolean;
  weekly_summary?: boolean;
  security_alerts?: boolean;
}
