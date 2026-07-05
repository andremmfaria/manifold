import { Entity, Index, ManyToOne, Property } from "@mikro-orm/decorators/es";

import { CreatedAtUuidEntity } from "./base.js";
import { Account, ProviderConnection } from "./accounts.js";

/**
 * `sync_runs` (0002_data_in). `errorDetail` is plain native JSON, deliberately NOT one of the
 * encrypted custom Types (schema-truth.md: "error_detail JSON NULL -- plaintext (native JSON, NOT
 * encrypted)"). No `updatedAt`.
 */
@Entity({ tableName: "sync_runs" })
export class SyncRun extends CreatedAtUuidEntity {
  @ManyToOne({
    entity: () => ProviderConnection,
    fieldName: "provider_connection_id",
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_sync_runs_provider_connection_id" })
  providerConnection!: ProviderConnection;

  @ManyToOne({
    entity: () => Account,
    fieldName: "account_id",
    nullable: true,
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_sync_runs_account_id" })
  account?: Account | null;

  @Property({ type: "text" })
  status!: string;

  @Property({ type: "datetime", nullable: true })
  startedAt?: Date | null;

  @Property({ type: "datetime", nullable: true })
  completedAt?: Date | null;

  @Property({ type: "integer", nullable: true })
  accountsSynced?: number | null;

  @Property({ type: "integer", nullable: true })
  transactionsSynced?: number | null;

  @Property({ type: "integer", nullable: true })
  newTransactions?: number | null;

  @Property({ type: "text", nullable: true })
  errorCode?: string | null;

  /** Plaintext native JSON -- not `EncryptedJSONType` (schema-truth.md). */
  @Property({ type: "json", nullable: true })
  errorDetail?: unknown;
}
