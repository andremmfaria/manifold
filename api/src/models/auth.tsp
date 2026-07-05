import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

model LoginRequest {
  /** Accepts EITHER a username OR an email address. Resolution rule (auth.py `login`):
   * the backend runs `WHERE username == identifier OR email == lower(identifier)` — an
   * exact (case-sensitive) match against `username`, OR a case-insensitive match against
   * `email`. There is no separate "login type" flag; whichever column matches first wins. */
  username: string;
  password: string;
}

model TokenResponse {
  access_token: string;
  token_type: string = "bearer";
  expires_in: int32;
  idle_expires_at?: utcDateTime;
  /** Remaining seconds until idle expiry, computed server-side so clients anchor their
   * countdown to their own clock (now + this) rather than the absolute idle_expires_at,
   * which breaks under client/server clock skew. */
  idle_expires_in_seconds?: int32;
  idle_ttl_seconds?: int32;
}

model MeResponse {
  id: string;
  username: string;
  role: Role;
  /** snake_case per this contract's hard rule. NOTE: the live Python schema
   * (schemas/auth.py `MeResponse`) actually serializes this field as camelCase
   * `mustChangePassword` — a pre-existing FE/BE inconsistency flagged in the parity audit
   * (slice-1 F1). This contract intentionally specifies the corrected snake_case name;
   * the Node backend must serve `must_change_password`, not the Python field name verbatim. */
  must_change_password: boolean;
  first_name?: string;
  last_name?: string;
  idle_expires_at?: utcDateTime;
  idle_expires_in_seconds?: int32;
  idle_ttl_seconds?: int32;
}

model ChangePasswordRequest {
  current_password: string;
  new_password: string;
}

model SessionResponse {
  id: string;
  device_label?: string;
  user_agent?: string;
  ip_first?: string;
  ip_last?: string;
  last_seen_at: utcDateTime;
  created_at: utcDateTime;
  revoked_at?: utcDateTime;
  is_current: boolean = false;
}

model HeartbeatResponse {
  idle_expires_at: utcDateTime;
  idle_expires_in_seconds: int32;
  idle_ttl_seconds: int32;
}

/** Role enum — exactly 2 values per this contract's hard rule (models/user.py `role: String(32)`
 * plus the app-level check `role != "superadmin"`; only these 2 values are ever assigned by
 * domain/users.py). */
enum Role {
  regular,
  superadmin,
}
