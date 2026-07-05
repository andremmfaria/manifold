import { Entity, Index, ManyToOne, Property } from "@mikro-orm/decorators/es";

import { UuidEntity } from "./base.js";
import { User } from "./users.js";

/**
 * Phase I.6 (plan §9 item 6): `audit_log`, a NET NEW table with no Python/alembic counterpart
 * (same "additive, Node-only" category as `preferences.ts`/`job-run-status.ts`/`invites.ts`).
 *
 * SCOPE (deliberately narrow, flagged): this is a *security/administrative* audit log --
 * authentication events and user/access-lifecycle changes -- not a generic data-mutation log.
 * Routine domain CRUD (accounts, transactions, alarms, connections, ...) is NOT written here;
 * that would be a much larger blast radius (every handler in the app) for a plan item whose
 * wording ("administrative and security-relevant actions", see the FE's pre-existing
 * `NotYetAvailable` stub copy this replaces) matches the narrower scope. See
 * `domain/audit-log.ts`'s doc comment for the exact list of instrumented call sites.
 *
 * `actorUser` is nullable + `deleteRule: "set null"` (not cascade) -- an audit trail must survive
 * the user row it refers to being deleted/deactivated later (matches `invites.ts`'s
 * `invitedBy` FK, the one other nullable/set-null actor reference in this port).
 *
 * `metadata` is plain (unencrypted) `json`, NOT `EncryptedJSONType` -- deliberate: this feed is
 * read cross-user by a superadmin (no single owner DEK context applies), and entries only ever
 * carry non-secret correlation data (ids, field names changed, attempted usernames) -- never
 * passwords, tokens, or other DEK-protected values. Same plain-`"json"` convention already used
 * by `sync.ts`'s `errorDetail`.
 */
@Entity({ tableName: "audit_log" })
export class AuditLogEntry extends UuidEntity {
  @ManyToOne({
    entity: () => User,
    fieldName: "actor_user_id",
    nullable: true,
    deleteRule: "set null",
    index: false,
  })
  @Index({ name: "ix_audit_log_actor_user_id" })
  actorUser?: User | null;

  @Property({ type: "text" })
  action!: string;

  @Property({ type: "text", nullable: true, fieldName: "target_type" })
  targetType?: string | null;

  @Property({ type: "text", nullable: true, fieldName: "target_id" })
  targetId?: string | null;

  @Property({ type: "json", nullable: true })
  metadata?: Record<string, unknown> | null;

  @Property({ type: "text", nullable: true, fieldName: "ip_address" })
  ipAddress?: string | null;

  @Property({ type: "datetime", fieldName: "occurred_at" })
  @Index({ name: "ix_audit_log_occurred_at" })
  occurredAt!: Date;
}
