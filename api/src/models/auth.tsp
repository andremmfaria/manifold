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
  /** Phase I.5 (plan §9 item 5): replaces the legacy `role: Role` string. Superadmin is now an
   * additive capability flag on an otherwise-normal user, not a separate identity. */
  is_superadmin: boolean;
  /** snake_case per this contract's hard rule. NOTE: the live Python schema
   * (schemas/auth.py `MeResponse`) actually serializes this field as camelCase
   * `mustChangePassword` — a pre-existing FE/BE inconsistency flagged in the parity audit
   * (slice-1 F1). This contract intentionally specifies the corrected snake_case name;
   * the Node backend must serve `must_change_password`, not the Python field name verbatim. */
  must_change_password: boolean;
  first_name?: string;
  last_name?: string;
  /** Phase I.1 (plan §9 item 1): added so the self-service profile form has something to seed
   * from -- previously `email` was writable at user-creation time but never read back on `/me`. */
  email?: string;
  idle_expires_at?: utcDateTime;
  idle_expires_in_seconds?: int32;
  idle_ttl_seconds?: int32;
}

model ChangePasswordRequest {
  current_password: string;
  new_password: string;
}

/** Phase I.1 (plan §9 item 1): self-service profile update, distinct from the admin-only
 * `UserUpdateRequest` (users.tsp) -- deliberately excludes `is_superadmin`/`is_active`/
 * `must_change_password`, which only an admin (or the dedicated password-change/must-change-
 * password flows) may set. Avatar/photo (named in the plan item) is explicitly OUT of scope here:
 * this codebase has no file/blob storage infrastructure anywhere (verified -- no S3 client, no
 * upload endpoint, no binary-asset column on any entity), so building one from scratch is a new
 * infra dependency beyond this item's stated scope, not a contract-shape decision; flagged for a
 * follow-up rather than silently built as an ad hoc data: URI column. */
model SelfProfileUpdateRequest {
  /** Omitted or `null` = leave unchanged, matching the admin `UserUpdateRequest`'s existing
   * "set if provided, non-null" convention (domain/users.ts's `updateUser`) rather than inventing
   * a separate clear-to-null semantic for just this field. */
  first_name?: string | null;
  last_name?: string | null;
  /** Unique across users (same constraint as at creation time) -- a 409 `ConflictError` is
   * returned if another user already has it. */
  email?: string | null;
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

/** Phase I.12 (plan §9 item 12): completes the email-invite flow -- the invitee follows the
 * emailed link (which carries `token`) and sets their own password here. Public route (no auth
 * cookie exists yet); see middleware/auth.ts's PUBLIC_ROUTES. */
model AcceptInviteRequest {
  token: string;
  // No @minLength -- matches this contract's existing convention (ChangePasswordRequest.
  // new_password has no length constraint either; Python never enforced one, and I.8's
  // password-policy config is a stored value, not yet wired into any actual validation path).
  password: string;
}
