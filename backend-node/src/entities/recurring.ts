import { Entity, Index, ManyToOne, Property, Unique } from "@mikro-orm/decorators/es";

import {
  EncryptedDecimalType,
  EncryptedJSONType,
  EncryptedTextType,
} from "../crypto/encrypted-types.js";
import { TimestampedUuidEntity } from "./base.js";
import { Account } from "./accounts.js";

/**
 * `recurrence_profiles` (0003_alarms_notifiers). `cadence_stddev`/`confidence` are plain
 * (unencrypted) fixed-precision `NUMERIC` columns -- the only non-encrypted numeric columns in
 * the schema besides `events.confidence` -- kept as decimal strings (MikroORM's default decimal
 * JS type), never through `Number`, for the same precision reasons as `EncryptedDecimalType`.
 */
@Entity({ tableName: "recurrence_profiles" })
export class RecurrenceProfile extends TimestampedUuidEntity {
  @ManyToOne({
    entity: () => Account,
    fieldName: "account_id",
    deleteRule: "no action",
    index: false,
  })
  account!: Account;

  @Property({ type: EncryptedTextType, nullable: true })
  label?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  merchantPattern?: string | null;

  @Property({ type: EncryptedDecimalType, nullable: true })
  amountMean?: unknown;

  @Property({ type: EncryptedDecimalType, nullable: true })
  amountStddev?: unknown;

  @Property({ type: "integer", nullable: true })
  cadenceDays?: number | null;

  @Property({ type: "decimal", precision: 6, scale: 2, nullable: true })
  cadenceStddev?: string | null;

  @Property({ type: "decimal", precision: 5, scale: 4, nullable: true })
  confidence?: string | null;

  @Property({ type: "datetime", nullable: true })
  firstSeen?: Date | null;

  @Property({ type: "datetime", nullable: true })
  lastSeen?: Date | null;

  @Property({ type: "datetime", nullable: true })
  nextPredictedAt?: Date | null;

  @Property({ type: EncryptedDecimalType, nullable: true })
  nextPredictedAmount?: unknown;

  @Property({ type: "text", nullable: true })
  status?: string | null;

  @Property({ type: "text", nullable: true })
  dataSource?: string | null;
}

/** `direct_debits` (0002_data_in). */
@Entity({ tableName: "direct_debits" })
@Unique({
  name: "uq_direct_debits_account_provider_mandate",
  properties: ["account", "providerMandateId"],
})
export class DirectDebit extends TimestampedUuidEntity {
  @ManyToOne({
    entity: () => Account,
    fieldName: "account_id",
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_direct_debits_account_id" })
  account!: Account;

  @Property({ type: "text", nullable: true })
  providerMandateId?: string | null;

  @Property({ type: EncryptedTextType })
  name!: string;

  @Property({ type: "text", nullable: true })
  status?: string | null;

  @Property({ type: EncryptedDecimalType, nullable: true })
  amount?: unknown;

  @Property({ type: EncryptedTextType, nullable: true })
  currency?: string | null;

  @Property({ type: "text", nullable: true })
  frequency?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  reference?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  lastPaymentDate?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  nextPaymentDate?: string | null;

  @Property({ type: EncryptedDecimalType, nullable: true })
  nextPaymentAmount?: unknown;

  @Property({ type: EncryptedJSONType, nullable: true })
  rawPayload?: unknown;
}

/** `standing_orders` (0002_data_in). */
@Entity({ tableName: "standing_orders" })
@Unique({
  name: "uq_standing_orders_account_provider_order",
  properties: ["account", "providerStandingOrderId"],
})
export class StandingOrder extends TimestampedUuidEntity {
  @ManyToOne({
    entity: () => Account,
    fieldName: "account_id",
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_standing_orders_account_id" })
  account!: Account;

  @Property({ type: "text", nullable: true })
  providerStandingOrderId?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  reference?: string | null;

  @Property({ type: "text", nullable: true })
  status?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  currency?: string | null;

  @Property({ type: "text", nullable: true })
  frequency?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  firstPaymentDate?: string | null;

  @Property({ type: EncryptedDecimalType, nullable: true })
  firstPaymentAmount?: unknown;

  @Property({ type: EncryptedTextType, nullable: true })
  nextPaymentDate?: string | null;

  @Property({ type: EncryptedDecimalType, nullable: true })
  nextPaymentAmount?: unknown;

  @Property({ type: EncryptedTextType, nullable: true })
  finalPaymentDate?: string | null;

  @Property({ type: EncryptedDecimalType, nullable: true })
  finalPaymentAmount?: unknown;

  @Property({ type: EncryptedTextType, nullable: true })
  previousPaymentDate?: string | null;

  @Property({ type: EncryptedDecimalType, nullable: true })
  previousPaymentAmount?: unknown;

  @Property({ type: EncryptedJSONType, nullable: true })
  rawPayload?: unknown;
}
