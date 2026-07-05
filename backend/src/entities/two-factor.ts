import type { Opt } from "@mikro-orm/core";
import { Entity, Index, ManyToOne, OneToOne, Property } from "@mikro-orm/decorators/es";

import { EncryptedTextType } from "../crypto/encrypted-types.js";
import { CreatedAtUuidEntity, UuidEntity } from "./base.js";
import { User } from "./users.js";

/**
 * Phase I.4 (plan §9 item 4, LAST of the non-I.4 Phase I items per the coordinator's own repeated
 * ordering instruction): 5 NET NEW tables backing passkeys/TOTP/recovery-codes, no Python
 * counterpart at all -- see `.plans/redesign/passkeys-2fa-design.md` (thinker-authored, APPROVED)
 * for the full design/threat-model. This file only carries the schema; every field's rationale
 * is in that doc, referenced per-entity below rather than re-derived here.
 *
 * Deliberately NO stored `is2fa_enabled` flag anywhere in this file -- computed at read time from
 * `UserTotp.confirmedAt != null OR webauthn credential count > 0` (`domain/two-factor.ts`), so a
 * bug that forgets to flip a flag can never silently desync from the actual enrollment state.
 */

/**
 * §2 `webauthn_credentials`. `credentialId`/`publicKey` are PLAINTEXT (not `EncryptedTextType`)
 * deliberately -- `credentialId` must be queryable BEFORE authentication (the authenticate/verify
 * flow looks up a credential by id from the browser's assertion, with no user DEK context open
 * yet), and both values are public key material by design (a stolen public key alone can't forge
 * a signature) -- encrypting them would add no confidentiality and would block the pre-auth
 * lookup entirely. `label` (a user-supplied device nickname, e.g. "YubiKey 5C") IS PII and is
 * `EncryptedTextType`, same as every other free-text user-authored field in this port.
 */
@Entity({ tableName: "webauthn_credentials" })
export class WebauthnCredential extends CreatedAtUuidEntity {
  @ManyToOne({ entity: () => User, fieldName: "user_id", deleteRule: "cascade", index: false })
  @Index({ name: "ix_webauthn_credentials_user_id" })
  user!: User;

  @Property({ type: "text", unique: true, fieldName: "credential_id" })
  credentialId!: string;

  @Property({ type: "blob", fieldName: "public_key" })
  publicKey!: Buffer;

  /** Signature counter, monotonic per credential -- replay defense (§6). Plain `integer`, not
   *  `bigint`: the WebAuthn/CTAP2 spec defines the authenticator's `signCount` as a 32-bit
   *  UNSIGNED integer (max ~4.29 billion), nowhere near `Number.MAX_SAFE_INTEGER` -- matching
   *  `@simplewebauthn/server`'s own `WebAuthnCredential.counter: number` exactly, with zero
   *  string/bigint conversion at the domain-layer boundary. (An earlier draft of this entity used
   *  `"bigint"`, reasoning that WebAuthn counters "might" need 64 bits -- that reasoning didn't
   *  hold up against the actual spec ceiling once checked, and MikroORM's SQLite driver hydrates
   *  a `"bigint"` column as a JS `bigint`, not the `string` that draft assumed; caught by this
   *  entity's own domain-layer test asserting a round-tripped counter value.) */
  @Property({ type: "integer" })
  counter!: number;

  /** `AuthenticatorTransport[]` from the registration response, JSON-encoded; used to populate
   *  `allowCredentials` transport hints on subsequent authentication ceremonies. Plain (not
   *  encrypted) -- not secret, just a UX hint. */
  @Property({ type: "json", nullable: true })
  transports?: string[] | null;

  @Property({ type: "text", nullable: true })
  aaguid?: string | null;

  @Property({ type: "boolean", fieldName: "backed_up" })
  backedUp!: boolean;

  @Property({ type: "string", length: 32, nullable: true, fieldName: "device_type" })
  deviceType?: string | null;

  @Property({ type: EncryptedTextType, nullable: true })
  label?: string | null;

  @Property({ type: "datetime", nullable: true, fieldName: "last_used_at" })
  lastUsedAt?: Date | null;
}

/**
 * §2 `user_totp`. 1:1 with `User` (same shared-PK-on-`user_id` convention as `UserPreferences`/
 * `NotificationPreferences`) -- a user has at most one TOTP secret, ever; re-enrolling replaces
 * the row in place rather than accumulating history. `secret` is the crown jewel this whole
 * design's threat model centers on: `EncryptedTextType`, under the SAME per-user DEK as every
 * other PII column (§0's premise correction -- no separate "pre-DEK-unlock" secret store is
 * needed, since `getUserDek` only needs `SECRET_KEY`, never the user's password). `confirmedAt`
 * null = enrollment started but never confirmed (the enroll step returns a `secret` the user
 * must prove possession of via `confirmTotp` before `is2faEnabled` ever sees it) -- an
 * unconfirmed row does NOT gate login. `lastUsedStep` is the anti-replay guard: a TOTP code for
 * a step at-or-before this value is rejected even if otherwise valid (defeats an attacker who
 * captured one code in transit before the legitimate request lands).
 */
@Entity({ tableName: "user_totp" })
export class UserTotp {
  @OneToOne(() => User, { primary: true, fieldName: "user_id", deleteRule: "cascade" })
  user!: User;

  @Property({ type: EncryptedTextType })
  secret!: string;

  @Property({ type: "datetime", nullable: true, fieldName: "confirmed_at" })
  confirmedAt?: Date | null;

  @Property({ type: "integer", nullable: true, fieldName: "last_used_step" })
  lastUsedStep?: number | null;

  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;

  @Property({ type: "datetime", onCreate: () => new Date(), onUpdate: () => new Date() })
  updatedAt!: Opt<Date>;
}

/**
 * §2 `recovery_codes`. One row per issued code (10 issued per `regenerateRecoveryCodes`/
 * `confirmTotp` call, matching common TOTP-app conventions). `codeHash` is a plain SHA-256 hex
 * digest (`auth/session.ts::hashToken`, the SAME hash already used for refresh tokens/invite
 * tokens) -- NOT `EncryptedTextType`. This is deliberate, not an oversight: recovery-code login
 * happens BEFORE any user context is known (the caller only has a code, not a username), so the
 * lookup must be a DEK-free indexed hash match, exactly like `RefreshToken.tokenHash`/
 * `UserInvite.tokenHash`. Irreversibility of SHA-256 at the code's >=80-bit source entropy
 * (`domain/two-factor.ts`'s `randomBytes(10)` generator) is what makes hashing-not-encryption a
 * sound substitute here -- per the design doc, this entropy floor is MANDATORY, not a nice-to-have.
 */
@Entity({ tableName: "recovery_codes" })
export class RecoveryCode extends CreatedAtUuidEntity {
  @ManyToOne({ entity: () => User, fieldName: "user_id", deleteRule: "cascade", index: false })
  @Index({ name: "ix_recovery_codes_user_id" })
  user!: User;

  @Property({ type: "text", unique: true, fieldName: "code_hash" })
  codeHash!: string;

  @Property({ type: "datetime", nullable: true, fieldName: "used_at" })
  usedAt?: Date | null;
}

/**
 * §2 `webauthn_challenges`. Single-use by construction: a ceremony's challenge row is DELETED the
 * moment it's consumed (verified or expired-and-swept), never marked "used" and kept around --
 * there is no legitimate reason to retain a spent challenge, and keeping the table small keeps
 * the pre-auth (no user known yet) authenticate-options lookup path cheap. `user` is nullable:
 * a `null` row backs a discoverable/passwordless authentication ceremony (no `allowCredentials`
 * restriction, no user resolved yet) -- registration and 2nd-factor-authentication ceremonies
 * always set it, matching the design doc's ceremony-type split.
 */
@Entity({ tableName: "webauthn_challenges" })
export class WebauthnChallenge extends CreatedAtUuidEntity {
  @ManyToOne({
    entity: () => User,
    fieldName: "user_id",
    nullable: true,
    deleteRule: "cascade",
    index: false,
  })
  @Index({ name: "ix_webauthn_challenges_user_id" })
  user?: User | null;

  @Property({ type: "text" })
  challenge!: string;

  /** `"registration"` | `"authentication"`. */
  @Property({ type: "string", length: 20 })
  ceremony!: string;

  @Property({ type: "datetime", fieldName: "expires_at" })
  expiresAt!: Date;
}

/**
 * §2 `mfa_throttle`. 1:1 with `User` (same shared-PK convention as `UserTotp` above) -- one shared
 * failure counter per user across ALL 2nd-factor methods (TOTP, recovery code, WebAuthn), per the
 * design doc's §3 "5 consecutive factor failures -> 15-min lock" rule. A single shared counter
 * (not per-method) is deliberate: an attacker who fails TOTP 3 times then switches to guessing
 * recovery codes should not get a fresh 5-try budget just by changing method.
 */
@Entity({ tableName: "mfa_throttle" })
export class MfaThrottle {
  @OneToOne(() => User, { primary: true, fieldName: "user_id", deleteRule: "cascade" })
  user!: User;

  @Property({ type: "integer", fieldName: "failed_count", default: 0 })
  failedCount: number = 0;

  @Property({ type: "datetime", nullable: true, fieldName: "locked_until" })
  lockedUntil?: Date | null;

  @Property({ type: "datetime", onCreate: () => new Date(), onUpdate: () => new Date() })
  updatedAt!: Opt<Date>;
}
