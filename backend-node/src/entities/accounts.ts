import type { Opt } from "@mikro-orm/core";
import { Entity, Index, ManyToOne, Property, Unique } from "@mikro-orm/decorators/es";

import { EncryptedJSONType, EncryptedTextType } from "../crypto/encrypted-types.js";
import { TimestampedUuidEntity, UuidEntity } from "./base.js";
import { User } from "./users.js";

// Account/AccountIdentity/AccountIdentifier/AccountIdentityAssertion/ProviderConnection all live
// in this one module because they mutually reference each other (Account <-> AccountIdentity is
// a two-way FK pair, AccountIdentity/AccountIdentifier are self-referential) -- keeping them in
// one file avoids ESM circular-import ordering issues between separate entity modules.

/** `provider_connections` (0002_data_in). */
@Entity({ tableName: "provider_connections" })
export class ProviderConnection extends TimestampedUuidEntity {
  @ManyToOne({ entity: () => User, fieldName: "user_id", deleteRule: "no action", index: false })
  @Index({ name: "ix_provider_connections_user_id" })
  user!: User;

  @Property({ type: EncryptedTextType })
  providerType!: string;

  @Property({ type: EncryptedTextType, nullable: true })
  displayName?: string | null;

  /** ORM-level default only in Python (no DB server_default) -- matched here via `default:`
   *  on a plain (unencrypted) Text column, which in MikroORM still only takes effect at
   *  insert-time via the entity constructor default, not a DDL DEFAULT, when left off `default`
   *  at the schema level would still emit one -- to stay ORM-level only we rely on the class
   *  field initializer, not the `@Property` `default` option (see `status`/`authStatus`). */
  @Property({ type: "text" })
  status: string = "inactive";

  @Property({ type: "text" })
  authStatus: string = "connected";

  @Property({ type: EncryptedJSONType, nullable: true })
  credentialsEncrypted?: unknown;

  @Property({ type: EncryptedJSONType, nullable: true })
  config?: unknown;

  @Property({ type: "datetime", nullable: true })
  consentExpiresAt?: Date | null;

  @Property({ type: "datetime", nullable: true })
  lastSyncAt?: Date | null;
}

/** `accounts` (0002_data_in, +0005_account_identity). */
@Entity({ tableName: "accounts" })
@Unique({
  name: "uq_accounts_provider_account",
  properties: ["providerConnection", "providerAccountId"],
})
export class Account extends UuidEntity {
  @ManyToOne({ entity: () => User, fieldName: "user_id", deleteRule: "no action", index: false })
  @Index({ name: "ix_accounts_user_id" })
  user!: User;

  @ManyToOne({
    entity: () => ProviderConnection,
    fieldName: "provider_connection_id",
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_accounts_provider_connection_id" })
  providerConnection!: ProviderConnection;

  @Property({ type: "text" })
  providerAccountId!: string;

  @Property({ type: EncryptedTextType })
  accountType!: string;

  @Property({ type: EncryptedTextType })
  currency!: string;

  @Property({ type: EncryptedTextType, nullable: true })
  displayName?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  iban?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  sortCode?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  accountNumber?: string | null;

  /** DRIFT A: DB-level `server_default true` in alembic head, ORM-only in the Python model. */
  @Property({ type: "boolean", default: true })
  isActive: boolean = true;

  @Property({ type: EncryptedJSONType, nullable: true })
  rawPayload?: unknown;

  @ManyToOne({
    entity: () => AccountIdentity,
    fieldName: "identity_id",
    nullable: true,
    deleteRule: "no action",
    foreignKeyName: "fk_accounts_identity_id",
    index: false,
  })
  @Index({ name: "ix_accounts_identity_id" })
  identity?: AccountIdentity | null;

  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;

  @Property({ type: "datetime", onCreate: () => new Date(), onUpdate: () => new Date() })
  updatedAt!: Opt<Date>;
}

/** `account_identities` (0005_account_identity) -- self-referential (`merged_into`). */
@Entity({
  tableName: "account_identities",
  checks: [{ name: "ck_account_identities_origin", expression: "origin in ('auto','manual')" }],
} as any)
export class AccountIdentity extends TimestampedUuidEntity {
  @ManyToOne({ entity: () => User, fieldName: "user_id", deleteRule: "no action", index: false })
  @Index({ name: "ix_account_identities_user_id" })
  user!: User;

  @ManyToOne({
    entity: () => Account,
    fieldName: "master_account_id",
    nullable: true,
    deleteRule: "no action",
    index: false,
  })
  masterAccount?: Account | null;

  @Property({ type: "text" })
  origin: string = "auto";

  @ManyToOne({
    entity: () => AccountIdentity,
    fieldName: "merged_into",
    nullable: true,
    deleteRule: "no action",
    index: false,
  })
  mergedInto?: AccountIdentity | null;

  @Property({ type: "datetime", nullable: true })
  mergedAt?: Date | null;
}

/** `account_identifiers` (0005_account_identity) -- self-ref FK to `account_identities` via `merged_from_identity`. */
@Entity({
  tableName: "account_identifiers",
  checks: [
    { name: "ck_account_identifiers_id_type", expression: "id_type in ('iban','scan','aba')" },
  ],
} as any)
@Unique({
  name: "uq_account_identifiers_user_type_hmac_currency",
  properties: ["user", "idType", "valueHmac", "currency"],
})
export class AccountIdentifier extends UuidEntity {
  @ManyToOne({
    entity: () => AccountIdentity,
    fieldName: "identity_id",
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_account_identifiers_identity_id" })
  identity!: AccountIdentity;

  @ManyToOne({ entity: () => User, fieldName: "user_id", deleteRule: "no action", index: false })
  @Index({ name: "ix_account_identifiers_user_id" })
  user!: User;

  /** Bounded for MariaDB indexability, though the CHECK limits values to <=4 chars. */
  @Property({ type: "string", length: 16 })
  idType!: string;

  /** HMAC-SHA256 hex digest, fixed length -- MariaDB UNIQUE/index needs a bounded type. */
  @Property({ type: "string", length: 64 })
  valueHmac!: string;

  /** ISO4217 or sentinel `'-'` -- code deliberately avoids NULL here so the composite UNIQUE bites. */
  @Property({ type: "string", length: 8, nullable: true })
  currency?: string | null;

  @Property({ type: "datetime" })
  lastSeenAt!: Date;

  @Property({ type: "datetime", nullable: true })
  retiredAt?: Date | null;

  @ManyToOne({
    entity: () => AccountIdentity,
    fieldName: "merged_from_identity",
    nullable: true,
    deleteRule: "no action",
    index: false,
  })
  mergedFromIdentity?: AccountIdentity | null;

  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;
}

/** `account_identity_assertions` (0005_account_identity). */
@Entity({
  tableName: "account_identity_assertions",
  checks: [
    { name: "ck_account_identity_assertions_kind", expression: "kind in ('same','do_not_merge')" },
  ],
} as any)
export class AccountIdentityAssertion extends UuidEntity {
  @ManyToOne({ entity: () => User, fieldName: "user_id", deleteRule: "no action", index: false })
  @Index({ name: "ix_account_identity_assertions_user_id" })
  user!: User;

  @Property({ type: "text" })
  kind!: string;

  @ManyToOne({
    entity: () => Account,
    fieldName: "account_a_id",
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_account_identity_assertions_account_a_id" })
  accountA!: Account;

  @ManyToOne({
    entity: () => Account,
    fieldName: "account_b_id",
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_account_identity_assertions_account_b_id" })
  accountB!: Account;

  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;
}
