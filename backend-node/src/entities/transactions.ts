import { Entity, Index, ManyToOne, Property, Unique } from "@mikro-orm/decorators/es";

import {
  EncryptedDecimalType,
  EncryptedJSONType,
  EncryptedTextType,
} from "../crypto/encrypted-types.js";
import { CreatedAtUuidEntity, TimestampedUuidEntity } from "./base.js";
import { Account } from "./accounts.js";
import { Card } from "./cards.js";
import { RecurrenceProfile } from "./recurring.js";

/**
 * `transactions` (0002_data_in, +0003_alarms_notifiers FK, +0006_txn_dedup). Two independent
 * dedup tiers: legacy `dedup_hash` (MD5 of `connection_id:provider_transaction_id`) and Tier-1
 * `identity_dedup_hash` (HMAC-SHA256, identity-scoped) -- `db-operation-inventory.md` F10.
 * `transaction_type` is the one plaintext (non-encrypted) free-text column here.
 */
@Entity({ tableName: "transactions" })
@Unique({
  name: "uq_transactions_account_provider_txn",
  properties: ["account", "providerTransactionId"],
})
@Unique({ name: "uq_transactions_dedup_hash", properties: ["dedupHash"] })
@Unique({ name: "uq_transactions_identity_dedup_hash", properties: ["identityDedupHash"] })
export class Transaction extends TimestampedUuidEntity {
  @ManyToOne({
    entity: () => Account,
    fieldName: "account_id",
    nullable: true,
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_transactions_account_id" })
  account?: Account | null;

  @ManyToOne({
    entity: () => Card,
    fieldName: "card_id",
    nullable: true,
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_transactions_card_id" })
  card?: Card | null;

  @Property({ type: "text" })
  providerTransactionId!: string;

  @Property({ type: "text" })
  status!: string;

  @Property({ type: EncryptedDecimalType, nullable: true })
  amount?: unknown;

  @Property({ type: EncryptedTextType, nullable: true })
  currency?: string | null;

  /** Plaintext, unlike every other transaction descriptor column (schema-truth.md). */
  @Property({ type: "text", nullable: true })
  transactionType?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  transactionCategory?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  description?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  merchantName?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  merchantCategory?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  transactionDate?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  settledDate?: string | null;

  @Property({ type: EncryptedDecimalType, nullable: true })
  runningBalance?: unknown;

  @Property({ type: "text" })
  dedupHash!: string;

  /** DRIFT A: DB-level `server_default false` in alembic head, ORM-only in the Python model. */
  @Property({ type: "boolean", default: false })
  isRecurringCandidate: boolean = false;

  /**
   * DRIFT C: alembic head declares `String(36)` + the named FK below; the Python model has
   * neither (unbounded inferred VARCHAR, no FK -- a structural model bug). This entity matches
   * alembic head, not the model.
   */
  @ManyToOne({
    entity: () => RecurrenceProfile,
    fieldName: "recurrence_profile_id",
    nullable: true,
    deleteRule: "no action",
    foreignKeyName: "fk_transactions_recurrence_profile_id_recurrence_profiles",
    index: false,
  })
  recurrenceProfile?: RecurrenceProfile | null;

  /** Tier-1 identity-scoped dedup key (added 0006_txn_dedup). NULL rows are excluded from the
   *  UNIQUE constraint on all 3 dialects (SQL:2003 §4.15.2) -- code relies on this. */
  @Property({ type: "string", length: 64, nullable: true })
  identityDedupHash?: string | null;

  /** Tier-2 lookup key, non-unique (added 0006_txn_dedup). */
  @Property({ type: "string", length: 64, nullable: true })
  @Index({ name: "ix_transactions_content_hash" })
  contentHash?: string | null;

  /** DRIFT A: DB-level `server_default false` in alembic head (added 0006_txn_dedup). */
  @Property({ type: "boolean", default: false })
  isCrossConnectionDuplicate: boolean = false;

  @Property({ type: EncryptedJSONType, nullable: true })
  rawPayload?: unknown;
}

/** `pending_transactions` (0002_data_in). No `updatedAt` -- delete+reinsert wholesale each sync. */
@Entity({ tableName: "pending_transactions" })
export class PendingTransaction extends CreatedAtUuidEntity {
  @ManyToOne({
    entity: () => Account,
    fieldName: "account_id",
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_pending_transactions_account_id" })
  account!: Account;

  @Property({ type: "text", nullable: true })
  providerTransactionId?: string | null;

  @Property({ type: EncryptedDecimalType, nullable: true })
  amount?: unknown;

  @Property({ type: EncryptedTextType, nullable: true })
  currency?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  description?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  merchantName?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  transactionDate?: string | null;

  @Property({ type: EncryptedJSONType, nullable: true })
  rawPayload?: unknown;
}
