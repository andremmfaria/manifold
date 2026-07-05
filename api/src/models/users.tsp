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
  /** Phase I.5 (plan §9 item 5): replaces the legacy `role: Role` string. Superadmin is now an
   * additive capability flag on an otherwise-normal user, not a separate identity. */
  is_superadmin: boolean;
  is_active: boolean;
  must_change_password: boolean;
  created_at: utcDateTime;
}

model UserCreateRequest {
  username: string;
  password: string;
  is_superadmin: boolean = false;
  email?: string;
  first_name?: string;
  last_name?: string;
  must_change_password: boolean = false;
}

model UserUpdateRequest {
  is_active?: boolean;
  is_superadmin?: boolean;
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

/** Phase I.12 (plan §9 item 12): net-new email-invite flow, no Python counterpart. Creates the
 * user immediately (inactive, password deferred until acceptance) and emails an accept-invite
 * link -- see backend/src/entities/invites.ts's doc comment for the full design rationale. */
model UserInviteRequest {
  @minLength(1)
  username: string;
  email: string;
  is_superadmin?: boolean = false;
}

/** Phase I.5 (plan §9 item 5): the 11 resource groups a grant can cover, one row per
 * (owner, grantee, resource_group) rather than one whole-account `role` per (owner, grantee).
 * Matches `backend/src/entities/users.ts`'s `RESOURCE_GROUPS` exactly -- see that file's doc
 * comment for the grouping rationale (notification_deliveries folds under notifiers, sync_runs
 * folds under connections, dashboard is excluded as a cross-group summary view). */
enum ResourceGroup {
  accounts,
  transactions,
  cards,
  connections,
  alarms,
  notifiers,
  direct_debits,
  standing_orders,
  identities,
  events,
  recurrence_profiles,
}

/** R = read-only, RW = read+write, on the given resource group's data. */
enum AccessLevel {
  R,
  RW,
}

model AccessGrantCreateRequest {
  grantee_user_id: string;
  resource_group: ResourceGroup;
  level: AccessLevel;
}

model AccessGrantResponse {
  id: string;
  owner_user_id: string;
  grantee_user_id: string;
  grantee_username: string;
  resource_group: ResourceGroup;
  level: AccessLevel;
  granted_at: utcDateTime;
  granted_by?: string;
}
