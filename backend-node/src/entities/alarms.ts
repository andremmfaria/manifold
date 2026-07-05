import { Entity, Index, ManyToOne, Property, Unique } from "@mikro-orm/decorators/es";

import { EncryptedJSONType, EncryptedTextType } from "../crypto/encrypted-types.js";
import { CreatedAtUuidEntity, TimestampedUuidEntity, UuidEntity } from "./base.js";
import { Account } from "./accounts.js";
import { User } from "./users.js";

// The 7-table alarm group (AlarmDefinition/State/EvaluationResult/FiringEvent/
// AccountAssignment/NotifierAssignment/DefinitionVersion) plus NotifierConfig/
// NotificationDelivery live in one module: AlarmNotifierAssignment -> NotifierConfig and
// NotificationDelivery -> AlarmFiringEvent + NotifierConfig cross-reference in both directions,
// so splitting them would require circular ESM imports between two entity files.

/** `notifier_configs` (0003_alarms_notifiers). */
@Entity({ tableName: "notifier_configs" })
export class NotifierConfig extends TimestampedUuidEntity {
  @ManyToOne({ entity: () => User, fieldName: "user_id", deleteRule: "no action", index: false })
  user!: User;

  @Property({ type: EncryptedTextType })
  name!: string;

  @Property({ type: EncryptedTextType })
  type!: string;

  @Property({ type: EncryptedJSONType })
  config!: unknown;

  /** DRIFT A: DB-level `server_default true` in alembic head, ORM-only in the Python model. */
  @Property({ type: "boolean", default: true })
  isEnabled: boolean = true;
}

/** `alarm_definitions` (0003_alarms_notifiers). */
@Entity({ tableName: "alarm_definitions" })
export class AlarmDefinition extends TimestampedUuidEntity {
  @ManyToOne({ entity: () => User, fieldName: "user_id", deleteRule: "no action", index: false })
  user!: User;

  @Property({ type: EncryptedTextType })
  name!: string;

  @Property({ type: EncryptedJSONType, nullable: true })
  condition?: unknown;

  @Property({ type: "integer" })
  conditionVersion = 1;

  @Property({ type: "text" })
  status = "active";

  @Property({ type: "integer" })
  repeatCount = 1;

  @Property({ type: "integer" })
  forDurationMinutes = 0;

  @Property({ type: "integer" })
  cooldownMinutes = 60;

  /** DRIFT A: DB-level `server_default false` in alembic head, ORM-only in the Python model. */
  @Property({ type: "boolean", default: false })
  notifyOnResolve: boolean = false;
}

/** `alarm_states` (0003_alarms_notifiers). One row per alarm (`uq_alarm_states_alarm_id`). */
@Entity({ tableName: "alarm_states" })
@Unique({ name: "uq_alarm_states_alarm_id", properties: ["alarm"] })
export class AlarmState extends CreatedAtUuidEntity {
  @ManyToOne({
    entity: () => AlarmDefinition,
    fieldName: "alarm_id",
    deleteRule: "no action",
    index: false,
  })
  alarm!: AlarmDefinition;

  @Property({ type: "text" })
  state!: string;

  @Property({ type: "datetime", nullable: true })
  muteUntil?: Date | null;

  @Property({ type: "integer" })
  consecutiveTrue = 0;

  @Property({ type: "datetime", nullable: true })
  lastEvaluatedAt?: Date | null;

  @Property({ type: "datetime", nullable: true })
  lastFiredAt?: Date | null;

  @Property({ type: "datetime", nullable: true })
  lastResolvedAt?: Date | null;
}

/** `alarm_evaluation_results` (0003_alarms_notifiers). */
@Entity({ tableName: "alarm_evaluation_results" })
export class AlarmEvaluationResult extends CreatedAtUuidEntity {
  @ManyToOne({
    entity: () => AlarmDefinition,
    fieldName: "alarm_id",
    deleteRule: "no action",
    index: false,
  })
  alarm!: AlarmDefinition;

  @Property({ type: "datetime" })
  evaluatedAt!: Date;

  @Property({ type: "boolean" })
  result!: boolean;

  @Property({ type: "text", nullable: true })
  previousState?: string | null;

  @Property({ type: "text", nullable: true })
  newState?: string | null;

  @Property({ type: "integer", nullable: true })
  conditionVersion?: number | null;

  @Property({ type: EncryptedJSONType, nullable: true })
  contextSnapshot?: unknown;

  @Property({ type: EncryptedTextType, nullable: true })
  explanation?: string | null;
}

/** `alarm_firing_events` (0003_alarms_notifiers). */
@Entity({ tableName: "alarm_firing_events" })
export class AlarmFiringEvent extends CreatedAtUuidEntity {
  @ManyToOne({
    entity: () => AlarmDefinition,
    fieldName: "alarm_id",
    deleteRule: "no action",
    index: false,
  })
  alarm!: AlarmDefinition;

  @Property({ type: "datetime", nullable: true })
  firedAt?: Date | null;

  @Property({ type: "datetime", nullable: true })
  resolvedAt?: Date | null;

  @Property({ type: EncryptedTextType, nullable: true })
  explanation?: string | null;

  @Property({ type: EncryptedJSONType, nullable: true })
  conditionSnapshot?: unknown;

  @Property({ type: EncryptedJSONType, nullable: true })
  contextSnapshot?: unknown;

  @Property({ type: "integer" })
  notificationsSent = 0;
}

/** `alarm_account_assignments` (0003_alarms_notifiers). */
@Entity({ tableName: "alarm_account_assignments" })
@Unique({ name: "uq_alarm_account_assignments_pair", properties: ["alarm", "account"] })
export class AlarmAccountAssignment extends CreatedAtUuidEntity {
  @ManyToOne({
    entity: () => AlarmDefinition,
    fieldName: "alarm_id",
    deleteRule: "no action",
    index: false,
  })
  alarm!: AlarmDefinition;

  @ManyToOne({
    entity: () => Account,
    fieldName: "account_id",
    deleteRule: "no action",
    index: false,
  })
  account!: Account;
}

/** `alarm_notifier_assignments` (0003_alarms_notifiers). */
@Entity({ tableName: "alarm_notifier_assignments" })
@Unique({ name: "uq_alarm_notifier_assignments_pair", properties: ["alarm", "notifier"] })
export class AlarmNotifierAssignment extends CreatedAtUuidEntity {
  @ManyToOne({
    entity: () => AlarmDefinition,
    fieldName: "alarm_id",
    deleteRule: "no action",
    index: false,
  })
  alarm!: AlarmDefinition;

  @ManyToOne({
    entity: () => NotifierConfig,
    fieldName: "notifier_id",
    deleteRule: "no action",
    index: false,
  })
  notifier!: NotifierConfig;
}

/** `alarm_definition_versions` (0003_alarms_notifiers). Own `changed_at`, not `created_at`. */
@Entity({ tableName: "alarm_definition_versions" })
@Unique({
  name: "uq_alarm_definition_versions_definition_version",
  properties: ["alarmDefinition", "version"],
})
export class AlarmDefinitionVersion extends UuidEntity {
  @ManyToOne({
    entity: () => AlarmDefinition,
    fieldName: "alarm_definition_id",
    deleteRule: "no action",
    index: false,
  })
  alarmDefinition!: AlarmDefinition;

  @Property({ type: "integer" })
  version!: number;

  @Property({ type: EncryptedJSONType })
  condition!: unknown;

  @Property({ type: "datetime" })
  changedAt!: Date;
}

/** `notification_deliveries` (0003_alarms_notifiers). No `updatedAt`. */
@Entity({ tableName: "notification_deliveries" })
export class NotificationDelivery extends CreatedAtUuidEntity {
  @ManyToOne({
    entity: () => AlarmFiringEvent,
    fieldName: "alarm_firing_event_id",
    nullable: true,
    deleteRule: "no action",
    index: false,
  })
  alarmFiringEvent?: AlarmFiringEvent | null;

  @ManyToOne({
    entity: () => NotifierConfig,
    fieldName: "notifier_id",
    nullable: true,
    deleteRule: "no action",
    index: false,
  })
  notifier?: NotifierConfig | null;

  @ManyToOne({
    entity: () => User,
    fieldName: "user_id",
    nullable: true,
    deleteRule: "no action",
    index: false,
  })
  user?: User | null;

  @Property({ type: "text" })
  notificationType!: string;

  @Property({ type: "text" })
  status!: string;

  @Property({ type: "integer" })
  attemptCount = 0;

  @Property({ type: EncryptedTextType, nullable: true })
  renderedSubject?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  renderedBody?: string | null;

  @Property({ type: "datetime", nullable: true })
  firstAttemptedAt?: Date | null;

  @Property({ type: "datetime", nullable: true })
  lastAttemptedAt?: Date | null;

  @Property({ type: "datetime", nullable: true })
  deliveredAt?: Date | null;

  @Property({ type: EncryptedJSONType, nullable: true })
  requestPayload?: unknown;

  @Property({ type: EncryptedJSONType, nullable: true })
  responseDetail?: unknown;

  @Property({ type: "text", nullable: true })
  errorMessage?: string | null;
}
