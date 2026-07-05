import { Entity, Index, ManyToOne, Property } from "@mikro-orm/decorators/es";

import { EncryptedTextType } from "../crypto/encrypted-types.js";
import { CreatedAtUuidEntity } from "./base.js";
import { ProviderConnection } from "./accounts.js";
import { User } from "./users.js";

/**
 * `oauth_states` (0002_data_in, +0009_oauth_state_preconnection). `connectionId` was tightened
 * from NOT NULL to nullable in 0009 (NULL = first-connect, not-NULL = re-auth); `userId` +
 * `displayName` were added in the same revision. `connectionId` CASCADEs; `userId` does not
 * (schema-truth.md §10 cascade-delete list -- only `refresh_tokens.user_id` and this column
 * CASCADE in the entire schema).
 */
@Entity({ tableName: "oauth_states" })
export class OAuthState extends CreatedAtUuidEntity {
  @Property({ type: "text", unique: true })
  state!: string;

  @Property({ type: "text" })
  providerType!: string;

  @ManyToOne({
    entity: () => ProviderConnection,
    fieldName: "connection_id",
    nullable: true,
    deleteRule: "cascade",
    index: false,
  })
  @Index({ name: "ix_oauth_states_connection_id" })
  connection?: ProviderConnection | null;

  @ManyToOne({
    entity: () => User,
    fieldName: "user_id",
    deleteRule: "no action",
    foreignKeyName: "fk_oauth_states_user_id",
    index: false,
  })
  @Index({ name: "ix_oauth_states_user_id" })
  user!: User;

  @Property({ type: EncryptedTextType, nullable: true })
  displayName?: string | null;

  @Property({ type: "datetime" })
  expiresAt!: Date;
}
