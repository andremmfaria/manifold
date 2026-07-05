import type { Opt } from "@mikro-orm/core";
import { Entity, Index, ManyToOne, Property, Unique } from "@mikro-orm/decorators/es";

import { TimestampedUuidEntity, UuidEntity } from "./base.js";

/**
 * `users` (0001_initial, +0004_user_names). DRIFT A: `is_active`/`must_change_password` have a
 * DB-level `server_default` in alembic head that the Python model lacks (ORM `default=` only) --
 * declared here as real `default:` (DDL DEFAULT), per docs/schema-baseline.md.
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

  @Property({ type: "string", length: 32 })
  role!: string;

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

/** `account_access` (0001_initial). Cross-user grant model -- owner grants grantee access. */
@Entity({ tableName: "account_access" })
@Unique({ name: "uq_account_access_pair", properties: ["ownerUser", "granteeUser"] })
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
  role!: string;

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
