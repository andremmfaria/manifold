import type { Opt } from "@mikro-orm/core";
import { Entity, Index, PrimaryKey, Property, Unique } from "@mikro-orm/decorators/es";

import { EncryptedJSONType, EncryptedTextType, HmacBinaryType } from "../crypto/encrypted-types.js";
import { UuidEntity } from "./base.js";

/**
 * `instance_email_settings` (0007_email_subsystem). Singleton row, `id` defaults to the literal
 * `"default"` (not a random uuid4) -- matches the Python model's `default="default"`.
 */
@Entity({ tableName: "instance_email_settings" })
export class InstanceEmailSettings {
  @PrimaryKey({ type: "string", length: 36 })
  id: string = "default";

  @Property({ type: "string", length: 32 })
  provider!: string;

  @Property({ type: EncryptedJSONType, nullable: true })
  config?: unknown;

  @Property({ type: EncryptedTextType, nullable: true })
  fromAddress?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  fromName?: string | null;

  /** DRIFT A: DB-level `server_default false` in alembic head, ORM-only in the Python model. */
  @Property({ type: "boolean", default: false })
  isConfigured: boolean = false;

  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;

  @Property({ type: "datetime", onCreate: () => new Date(), onUpdate: () => new Date() })
  updatedAt!: Opt<Date>;
}

/**
 * `email_suppression` (0007_email_subsystem). DRIFT B (LIVE BUG, deliberately not reproduced):
 * `created_at` is set at the ORM level (`onCreate`) with no DB-level default, matching alembic
 * head exactly -- NOT the Python model's `server_default=func.now()`, which alembic head never
 * actually applied (see docs/schema-baseline.md). `addressHmac` uses `HmacBinaryType`
 * (task 8): platform-native blob (`BYTEA`/`BLOB`) everywhere except MariaDB, where it is
 * `VARBINARY(32)` -- a deliberate, whitelisted divergence from the Python model's unbounded
 * `LargeBinary` (empirically confirmed to trigger a MariaDB key-length warning in this phase's
 * alembic-head re-run).
 */
@Entity({ tableName: "email_suppression" })
@Unique({ name: "ix_email_suppression_address_hmac", properties: ["addressHmac"] })
export class EmailSuppression extends UuidEntity {
  @Property({ type: HmacBinaryType })
  addressHmac!: Buffer;

  @Property({ type: "string", length: 16 })
  reason!: string;

  @Property({ type: "string", length: 32 })
  source!: string;

  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;
}

/** `email_webhook_events` (0007_email_subsystem). DRIFT B, see `EmailSuppression` above. */
@Entity({ tableName: "email_webhook_events" })
@Index({
  name: "ix_email_webhook_events_provider_event_type",
  properties: ["provider", "eventType"],
})
export class EmailWebhookEvent extends UuidEntity {
  @Property({ type: "string", length: 32 })
  provider!: string;

  @Property({ type: "string", length: 32 })
  eventType!: string;

  @Property({ type: EncryptedJSONType })
  raw!: unknown;

  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;
}

/**
 * `instance_session_settings` (0008_session_idle_timeout, +Phase I.8 password policy columns).
 * Singleton row (`id="default"`). DRIFT A: `idle_ttl_seconds` has a DB-level `server_default
 * '900'` in alembic head, ORM-only (`default=900`) in the Python model.
 *
 * Phase I.8 (plan §9 item 8) added the 5 `password*`/`lockout*` columns below. Scope note, same
 * boundary as I.2/I.3/I.7: these are config VALUES only. No code path in this repo currently
 * enforces password length/complexity or login-attempt lockout at all (verified: no such check
 * anywhere in `domain/users.ts`/`handlers/auth.ts`, matching the Python original, which never
 * enforced this either) -- wiring real enforcement into the login/change-password/create-user
 * paths is a separate, security-sensitive behavior change explicitly deferred, not silently
 * implied by this config existing. Flagged here and in the contract/handler/frontend copy.
 */
@Entity({ tableName: "instance_session_settings" })
export class InstanceSessionSettings {
  @PrimaryKey({ type: "string", length: 36 })
  id: string = "default";

  @Property({ type: "integer", default: 900 })
  idleTtlSeconds: number = 900;

  @Property({ type: "integer", default: 8 })
  passwordMinLength: number = 8;

  @Property({ type: "boolean", default: false })
  passwordRequireUppercase: boolean = false;

  @Property({ type: "boolean", default: false })
  passwordRequireNumber: boolean = false;

  /** 0 = lockout disabled. */
  @Property({ type: "integer", default: 0 })
  lockoutThreshold: number = 0;

  @Property({ type: "integer", default: 15 })
  lockoutDurationMinutes: number = 15;

  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;

  @Property({ type: "datetime", onCreate: () => new Date(), onUpdate: () => new Date() })
  updatedAt!: Opt<Date>;
}

/**
 * `instance_settings` -- Phase I.7 (plan §9 item 7). NET NEW table, no Python/alembic
 * counterpart. Singleton row (`id="default"`), same shape as `InstanceSessionSettings`/
 * `InstanceEmailSettings` above.
 *
 * Scope note: `retentionDays` is a DISPLAY/CONFIG value only -- it is NOT read by
 * `jobs/retention.ts`'s `runDataRetentionJobs`, which keeps its existing 4 separate
 * per-table env-driven retention windows (`jobs/config.ts::jobsConfigFromEnv`) unchanged. Wiring
 * the actual retention job to consult this DB value live (instead of its fixed-at-process-start
 * env config) would be a real, separate behavior change to the job worker, not a "new storage
 * table + endpoint" change -- same scope boundary already drawn for I.2/I.3. Flagged here (and in
 * the contract/handler) rather than silently implying the two are connected.
 */
@Entity({ tableName: "instance_settings" })
export class InstanceSettings {
  @PrimaryKey({ type: "string", length: 36 })
  id: string = "default";

  @Property({ type: "string", length: 128, default: "Manifold" })
  name: string = "Manifold";

  /** IANA timezone name, e.g. "UTC", "Europe/London". Not validated against a full IANA
   *  database at write time (no such dependency exists in this codebase) -- accepted as a plain
   *  string, same trust level as every other free-text config value here. */
  @Property({ type: "string", length: 64, default: "UTC" })
  timezone: string = "UTC";

  @Property({ type: "integer", default: 90 })
  retentionDays: number = 90;

  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;

  @Property({ type: "datetime", onCreate: () => new Date(), onUpdate: () => new Date() })
  updatedAt!: Opt<Date>;
}
