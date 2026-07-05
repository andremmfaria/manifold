import { Entity, Index, ManyToOne, Property } from "@mikro-orm/decorators/es";

import { EncryptedJSONType, EncryptedTextType } from "../crypto/encrypted-types.js";
import { UuidEntity } from "./base.js";
import { Account } from "./accounts.js";
import { User } from "./users.js";

/**
 * `events` (0002_data_in). Own `occurred_at`/`recorded_at` timestamps instead of the usual
 * `created_at`/`updated_at` mixin. `confidence` is a plain (unencrypted) `NUMERIC(5,4)`.
 */
@Entity({ tableName: "events" })
export class Event extends UuidEntity {
  @Property({ type: "text" })
  eventType!: string;

  @Property({ type: "text" })
  sourceType!: string;

  @Property({ type: "decimal", precision: 5, scale: 4, nullable: true })
  confidence?: string | null;

  @ManyToOne({
    entity: () => Account,
    fieldName: "account_id",
    nullable: true,
    deleteRule: "no action",
    index: false,
  })
  @Index({ name: "ix_events_account_id" })
  account?: Account | null;

  @ManyToOne({ entity: () => User, fieldName: "user_id", deleteRule: "no action", index: false })
  @Index({ name: "ix_events_user_id" })
  user!: User;

  @Property({ type: EncryptedJSONType })
  payload!: unknown;

  @Property({ type: "datetime" })
  occurredAt!: Date;

  @Property({ type: "datetime" })
  recordedAt!: Date;

  @Property({ type: EncryptedTextType, nullable: true })
  explanation?: string | null;
}
