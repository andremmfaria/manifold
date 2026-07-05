import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

/** Phase I.7 (plan §9 item 7): net-new resource, no Python/alembic counterpart. Singleton,
 * superadmin-only. `retention_days` is a display/config value only -- NOT wired to the actual
 * data-retention job, which keeps its own separate env-driven per-table windows (see
 * backend/src/entities/instance.ts's InstanceSettings doc comment). */
model InstanceSettings {
  name: string;
  timezone: string;
  retention_days: int32;
  updated_at?: utcDateTime;
}

model InstanceSettingsUpdateRequest {
  @minLength(1)
  @maxLength(128)
  name?: string;
  @minLength(1)
  @maxLength(64)
  timezone?: string;
  @minValue(1)
  retention_days?: int32;
}
