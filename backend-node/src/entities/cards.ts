import { Entity, Index, ManyToOne, Property, Unique } from "@mikro-orm/decorators/es";

import {
  EncryptedDecimalType,
  EncryptedJSONType,
  EncryptedTextType,
} from "../crypto/encrypted-types.js";
import { CreatedAtUuidEntity, TimestampedUuidEntity } from "./base.js";
import { Account, ProviderConnection } from "./accounts.js";

/** `cards` (0002_data_in). */
@Entity({ tableName: "cards" })
@Unique({ name: "uq_cards_provider_card", properties: ["providerConnection", "providerCardId"] })
export class Card extends TimestampedUuidEntity {
  @ManyToOne({
    entity: () => ProviderConnection,
    fieldName: "provider_connection_id",
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_cards_provider_connection_id" })
  providerConnection!: ProviderConnection;

  @ManyToOne({
    entity: () => Account,
    fieldName: "account_id",
    nullable: true,
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_cards_account_id" })
  account?: Account | null;

  @Property({ type: "text" })
  providerCardId!: string;

  @Property({ type: EncryptedTextType, nullable: true })
  displayName?: string | null;

  @Property({ type: "text", nullable: true })
  cardNetwork?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  partialCardNumber?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  currency?: string | null;

  @Property({ type: EncryptedDecimalType, nullable: true })
  creditLimit?: unknown;

  @Property({ type: EncryptedJSONType, nullable: true })
  rawPayload?: unknown;
}

/** `balances` (0002_data_in). Append-only (no dedup) -- INSERT-only per sync, no `updatedAt`. */
@Entity({ tableName: "balances" })
export class Balance extends CreatedAtUuidEntity {
  @ManyToOne({
    entity: () => Account,
    fieldName: "account_id",
    nullable: true,
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_balances_account_id" })
  account?: Account | null;

  @ManyToOne({
    entity: () => Card,
    fieldName: "card_id",
    nullable: true,
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_balances_card_id" })
  card?: Card | null;

  @Property({ type: EncryptedDecimalType, nullable: true })
  available?: unknown;

  @Property({ type: EncryptedDecimalType, nullable: true })
  current?: unknown;

  @Property({ type: EncryptedTextType, nullable: true })
  currency?: string | null;

  @Property({ type: EncryptedDecimalType, nullable: true })
  overdraft?: unknown;

  @Property({ type: EncryptedDecimalType, nullable: true })
  creditLimit?: unknown;

  @Property({ type: "datetime", nullable: true })
  asOf?: Date | null;

  @Property({ type: "datetime" })
  recordedAt!: Date;

  @Property({ type: EncryptedJSONType, nullable: true })
  rawPayload?: unknown;
}
