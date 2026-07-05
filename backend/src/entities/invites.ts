import type { Opt } from "@mikro-orm/core";
import { Entity, Index, ManyToOne, Property } from "@mikro-orm/decorators/es";

import { UuidEntity } from "./base.js";
import { User } from "./users.js";

/**
 * `user_invites` -- Phase I.12 (plan §9 item 12). NET NEW table, no Python/alembic counterpart
 * (verified: no invite/signup-token concept anywhere in `backend-python-legacy/src/manifold/` --
 * `create_user` is the only user-creation path, admin-only, password set immediately).
 *
 * Design (documented since there's no Python source to defer to): the invited `User` row is
 * created immediately at invite time (not deferred until acceptance) -- `encryptedDek` derivation
 * only needs the server's own `SECRET_KEY` (`domain/users.ts::createUser`), never the user's own
 * password, so there is no "can't create the DEK yet" blocker. What IS deferred is login: the
 * invited user is created with `isActive: false` (reusing the EXISTING, already-tested login gate
 * -- `handlers/auth.ts`'s `login`/`getMe` both already reject `!user.isActive`) and a random,
 * never-disclosed placeholder password hash (the `passwordHash` column is NOT NULL; this avoids a
 * schema change to the `users` table to make it nullable just for this one transitional state).
 * Accepting the invite sets a real password and flips `isActive: true` -- no separate "activate"
 * step, no DEK re-wrapping (the DEK was never password-derived).
 *
 * Token handling mirrors `RefreshToken`'s own convention exactly: the raw token is generated,
 * emailed once, and never stored -- only its SHA-256 hash (`auth/session.ts::hashToken`, already
 * used for refresh tokens) is persisted, so a DB leak alone cannot forge an accept-invite request.
 */
@Entity({ tableName: "user_invites" })
export class UserInvite extends UuidEntity {
  @ManyToOne({
    entity: () => User,
    fieldName: "user_id",
    deleteRule: "cascade",
    index: false,
  })
  @Index({ name: "ix_user_invites_user_id" })
  user!: User;

  @ManyToOne({
    entity: () => User,
    fieldName: "invited_by_user_id",
    deleteRule: "set null",
    nullable: true,
    index: false,
  })
  invitedBy?: User | null;

  @Property({ type: "text", unique: true })
  tokenHash!: string;

  @Property({ type: "datetime" })
  expiresAt!: Date;

  @Property({ type: "datetime", nullable: true })
  acceptedAt?: Date | null;

  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;
}
