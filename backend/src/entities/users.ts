import type { Opt } from "@mikro-orm/core";
import { Entity, Index, ManyToOne, Property, Unique } from "@mikro-orm/decorators/es";

import { TimestampedUuidEntity, UuidEntity } from "./base.js";

/**
 * `users` (0001_initial, +0004_user_names, +Phase I.5 RBAC reshape). DRIFT A: `is_active`/
 * `must_change_password` have a DB-level `server_default` in alembic head that the Python model
 * lacks (ORM `default=` only) -- declared here as real `default:` (DDL DEFAULT), per
 * docs/schema-baseline.md.
 *
 * Phase I.5 (plan §9 item 5, `manifold-rbac-model` memory doc): the bare-string `role` column
 * ("regular"|"superadmin" -- the only two values the legacy Python code ever wrote, verified
 * against `backend-python-legacy/src/manifold/cli.py`'s `click.Choice`, the only place that
 * constrained it) is REPLACED by `isSuperadmin: boolean`. Superadmin is now an ADDITIVE capability
 * flag on an otherwise-normal user, not a separate identity -- every user has full RW on their own
 * data regardless of this flag; it only unlocks `requireSuperadmin`-gated system-management
 * endpoints. See `migrations/Migration20260705160000_rbac_reshape.ts` for the data migration.
 */
@Entity({ tableName: "users" })
export class User extends TimestampedUuidEntity {
  @Property({ type: "text", unique: true })
  username!: string;

  @Property({ type: "text", unique: true, nullable: true })
  email?: string | null;

  @Property({ type: "text", nullable: true })
  firstName?: string | null;

  @Property({ type: "text", nullable: true })
  lastName?: string | null;

  @Property({ type: "text" })
  passwordHash!: string;

  @Property({ type: "boolean", default: false })
  isSuperadmin: boolean = false;

  @Property({ type: "boolean", default: true })
  isActive: boolean = true;

  @Property({ type: "boolean", default: false })
  mustChangePassword: boolean = false;

  /** Raw AES-256-GCM-wrapped DEK (nonce+ct+tag), NOT a TypeDecorator/custom Type -- see schema-truth.md. */
  @Property({ type: "blob" })
  encryptedDek!: Buffer;
}

/** `user_sessions` (0001_initial, +0008_session_idle_timeout). No index on user_id, no CHECK. */
@Entity({ tableName: "user_sessions" })
export class UserSession extends UuidEntity {
  @ManyToOne({ entity: () => User, fieldName: "user_id", deleteRule: "no action", index: false })
  user!: User;

  @Property({ type: "text" })
  deviceCookieHash!: string;

  @Property({ type: "text", nullable: true })
  deviceLabel?: string | null;

  @Property({ type: "text", nullable: true })
  userAgent?: string | null;

  @Property({ type: "text", nullable: true })
  ipFirst?: string | null;

  @Property({ type: "text", nullable: true })
  ipLast?: string | null;

  @Property({ type: "datetime" })
  lastSeenAt!: Date;

  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;

  /** Added 0008_session_idle_timeout. */
  @Property({ type: "datetime", nullable: true })
  idleExpiresAt?: Date | null;

  @Property({ type: "datetime", nullable: true })
  revokedAt?: Date | null;

  @Property({ type: "text", nullable: true })
  revokeReason?: string | null;
}

/**
 * `refresh_tokens` (0001_initial). `user_id` CASCADEs (`schema-truth.md` §10 cascade-delete list);
 * `session_id` does not. Three named indexes (task 0 baseline) -- `ix_refresh_tokens_token_hash`
 * is deliberately redundant with the column's own UNIQUE (alembic head has both).
 */
@Entity({ tableName: "refresh_tokens" })
@Index({ name: "ix_refresh_tokens_token_hash", properties: ["tokenHash"] })
export class RefreshToken extends UuidEntity {
  @ManyToOne({
    entity: () => User,
    fieldName: "user_id",
    deleteRule: "cascade",
    index: false,
  })
  @Index({ name: "ix_refresh_tokens_user_id" })
  user!: User;

  @ManyToOne({
    entity: () => UserSession,
    fieldName: "session_id",
    deleteRule: "no action",
    index: false,
  })
  session!: UserSession;

  @Property({ type: "text", unique: true })
  tokenHash!: string;

  @Property({ type: "datetime" })
  issuedAt!: Date;

  @Property({ type: "datetime" })
  @Index({ name: "ix_refresh_tokens_expires_at" })
  expiresAt!: Date;

  @Property({ type: "datetime", nullable: true })
  revokedAt?: Date | null;
}

/**
 * Phase I.5's 11 shareable resource groups (plan §9 item 5 / design-inventory.md's "11
 * resource-group rows" in the grant modal). DELIBERATE GROUPING DECISION (not explicitly
 * enumerated anywhere in the plan docs): folds `notification_deliveries` under `notifiers`
 * (a delivery is just a notifier's send history, not independently shareable data) and
 * `sync_runs` under `connections` (same reasoning -- a sync run is a connection's own history),
 * and excludes `dashboard` (a summary VIEW aggregating whatever the caller can already see across
 * these 11 groups, not itself a distinct permission). The remaining 11 -- accounts, transactions,
 * cards, connections, alarms, notifiers, direct_debits, standing_orders, identities, events,
 * recurrence_profiles -- are exactly the resource groups whose handlers already call
 * `getAccessibleScope` (`auth/scope.ts`), confirming this is the real shareable-data surface.
 */
export const RESOURCE_GROUPS = [
  "accounts",
  "transactions",
  "cards",
  "connections",
  "alarms",
  "notifiers",
  "direct_debits",
  "standing_orders",
  "identities",
  "events",
  "recurrence_profiles",
] as const;

export type ResourceGroup = (typeof RESOURCE_GROUPS)[number];

/** R = read-only, RW = read+write, on the given resource group's data. */
export type AccessLevel = "R" | "RW";

/**
 * `account_access` (0001_initial, +Phase I.5 RBAC reshape). Cross-user grant model -- owner
 * grants grantee access, now per-(resource_group, level) rather than one whole-account role.
 *
 * Phase I.5: the old single `role` column ("viewer"|"editor" -- the only two values the frontend
 * grant UI ever sent, verified against `frontend/src/routes/settings/access.tsx`'s
 * `ROLE_OPTIONS`; the backend itself never validated or enforced this column at all, per
 * `manifold-rbac-model` memory doc and `backend-python-legacy/src/manifold/domain/ownership.py`'s
 * `get_accessible_scope`, which read the grant row's existence only, never `.role`) is replaced
 * by `resourceGroup` + `level`, with one row per (owner, grantee, resource_group) instead of one
 * row per (owner, grantee). See `migrations/Migration20260705160000_rbac_reshape.ts` for the data
 * migration (viewer -> R all groups, editor -> RW all groups, unexpected legacy role -> RW all
 * groups + a migration-time warning, per the plan's "more-permissive-and-flagged-for-review" rule
 * for ambiguous legacy data).
 */
@Entity({ tableName: "account_access" })
@Unique({
  name: "uq_account_access_pair",
  properties: ["ownerUser", "granteeUser", "resourceGroup"],
})
export class AccountAccess extends UuidEntity {
  @ManyToOne({
    entity: () => User,
    fieldName: "owner_user_id",
    deleteRule: "no action",
    index: false,
  })
  ownerUser!: User;

  @ManyToOne({
    entity: () => User,
    fieldName: "grantee_user_id",
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_account_access_grantee_user_id" })
  granteeUser!: User;

  @Property({ type: "string", length: 32 })
  resourceGroup!: ResourceGroup;

  @Property({ type: "string", length: 2 })
  level!: AccessLevel;

  @Property({ type: "datetime" })
  grantedAt!: Date;

  @ManyToOne({
    entity: () => User,
    fieldName: "granted_by",
    nullable: true,
    deleteRule: "no action",
    index: false,
  })
  grantedBy?: User | null;
}
