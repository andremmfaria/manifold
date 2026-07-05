import "@typespec/http";
import "./auth.tsp";

using TypeSpec.Http;

namespace Manifold;

model User {
  id: string;
  username: string;
  email?: string;
  first_name?: string;
  last_name?: string;
  role: Role;
  is_active: boolean;
  must_change_password: boolean;
  created_at: utcDateTime;
}

model UserCreateRequest {
  username: string;
  password: string;
  role: Role;
  email?: string;
  first_name?: string;
  last_name?: string;
  must_change_password: boolean = false;
}

model UserUpdateRequest {
  is_active?: boolean;
  role?: Role;
  first_name?: string;
  last_name?: string;
  must_change_password?: boolean;
}

model UserLookupResponse {
  id: string;
  username: string;
  first_name?: string;
  last_name?: string;
}

/** Ground truth: `AccountAccess.role` is a free-text `String(32)` column with no DB CHECK
 * constraint and no code-level enum today (domain/ownership.py's `get_accessible_scope` grants
 * full read access on ANY grant row regardless of this value) — kept as `string`, not an enum,
 * to match reality. Integration tests use `"viewer"` as an example value. */
model AccessGrantCreateRequest {
  grantee_user_id: string;
  role: string;
}

model AccessGrantResponse {
  id: string;
  owner_user_id: string;
  grantee_user_id: string;
  grantee_username: string;
  role: string;
  granted_at: utcDateTime;
  granted_by?: string;
}
