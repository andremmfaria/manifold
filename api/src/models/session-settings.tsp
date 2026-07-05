import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

/** Phase I.8 (plan §9 item 8) added the `password_*`/`lockout_*` fields below. Scope note (see
 * backend/src/entities/instance.ts's InstanceSessionSettings doc comment): config values only --
 * nothing in this codebase enforces password length/complexity or login-attempt lockout yet. */
model SessionSettings {
  idle_ttl_seconds: int32;
  password_min_length: int32;
  password_require_uppercase: boolean;
  password_require_number: boolean;
  /** 0 = lockout disabled. */
  lockout_threshold: int32;
  lockout_duration_minutes: int32;
  updated_at?: utcDateTime;
}

model SessionSettingsUpdateRequest {
  @minValue(600)
  @maxValue(28800)
  idle_ttl_seconds: int32;
  @minValue(4)
  @maxValue(128)
  password_min_length?: int32;
  password_require_uppercase?: boolean;
  password_require_number?: boolean;
  @minValue(0)
  lockout_threshold?: int32;
  @minValue(1)
  lockout_duration_minutes?: int32;
}
