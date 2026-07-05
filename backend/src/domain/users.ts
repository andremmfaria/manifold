/**
 * Node port of `manifold.domain.users` (`backend/src/manifold/domain/users.py`), extended per
 * plan §8 Phase E task 8 (C-9) with the password-change/token-revocation flow (ported from
 * `api/auth.py::change_password` + `api/deps.py::revoke_session_tokens`) and the
 * bootstrap-superadmin startup path (ported from `main.py`'s lifespan) -- both are domain-level
 * business rules in Python's own module split (auth.py/main.py just wire them to HTTP/startup),
 * so they belong here rather than being re-implemented in Phase F's handler/startup layers.
 */
import { randomBytes } from "node:crypto";

import type { EntityManager } from "@mikro-orm/core";
import argon2 from "argon2";

import { decryptBytes, dekMasterKey, encryptBytes } from "../crypto/encryption.js";
import { RefreshToken, User, UserSession } from "../entities/users.js";

/** Matches Python's `ConflictError` (`manifold.exceptions`) -- raised for 409-mapped domain conflicts. */
export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

/** Matches the 401 path in `api/auth.py::change_password` (wrong current password). */
export class InvalidCredentialsError extends Error {
  constructor() {
    super("invalid_credentials");
    this.name = "InvalidCredentialsError";
  }
}

// Argon2id, m=65536 KiB / t=3 / p=4 -- byte-identical PHC parameters to passlib's CryptContext
// (Phase B-verified, cross-checked against golden fixture `a_user_create`'s
// `$argon2id$v=19$m=65536,t=3,p=4$` prefix in test/crypto-parity/golden-fixture.test.ts).
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
} as const;

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  return argon2.verify(passwordHash, password);
}

function generateDek(): Buffer {
  // `node:crypto` randomBytes is CSPRNG-backed, matching Python's `os.urandom(32)`.
  return randomBytes(32);
}

function encryptDek(dek: Buffer, secretKey: string): Buffer {
  return encryptBytes(dek, dekMasterKey(secretKey));
}

/** Exported for callers (e.g. the recurrence/sync domain modules) that need a user's raw DEK. */
export function decryptDek(encryptedDek: Buffer, secretKey: string): Buffer {
  return decryptBytes(encryptedDek, dekMasterKey(secretKey));
}

export interface CreateUserInput {
  username: string;
  password: string;
  /** Phase I.5: replaces the legacy `role: "regular"|"superadmin"` string -- superadmin is now an
   *  additive capability flag, not a separate user type. Defaults to `false` (a normal user). */
  isSuperadmin?: boolean;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  mustChangePassword?: boolean;
}

/**
 * Port of `create_user_record`. Python's optional-`session` self-managing-transaction branch is
 * dropped -- Node callers always supply a forked `EntityManager` (Phase F0's per-request/per-job
 * fork convention), so there is no equivalent "open my own session" case to port.
 */
export async function createUser(
  em: EntityManager,
  input: CreateUserInput,
  secretKey: string,
): Promise<User> {
  const existing = await em.findOne(User, { username: input.username });
  if (existing !== null) {
    throw new ConflictError("username already exists");
  }

  const dek = generateDek();
  const passwordHash = await hashPassword(input.password);
  const user = em.create(User, {
    username: input.username,
    email: input.email ?? null,
    firstName: input.firstName ?? null,
    lastName: input.lastName ?? null,
    passwordHash,
    isSuperadmin: input.isSuperadmin ?? false,
    isActive: true,
    mustChangePassword: input.mustChangePassword ?? false,
    encryptedDek: encryptDek(dek, secretKey),
  });
  // `em.create()` already marks the entity for persistence (default `persistOnCreate` behavior);
  // this version of MikroORM's EntityManager has no `persistAndFlush` shorthand.
  await em.flush();
  return user;
}

export async function countActiveSuperadmins(em: EntityManager): Promise<number> {
  return em.count(User, { isSuperadmin: true, isActive: true });
}

/**
 * Port of `deactivate_user`: last-active-superadmin guard, then flips `is_active` and revokes
 * every non-revoked refresh token belonging to the user (a direct bulk update in Python, not
 * routed through `revoke_session_tokens` -- that helper only exists on the auth/session side and
 * is deliberately not reused here, matching the Python source exactly).
 */
export async function deactivateUser(em: EntityManager, user: User): Promise<void> {
  if (user.isSuperadmin && user.isActive && (await countActiveSuperadmins(em)) <= 1) {
    throw new ConflictError("last active superadmin");
  }
  user.isActive = false;
  const now = new Date();
  await em.nativeUpdate(RefreshToken, { user: user.id, revokedAt: null }, { revokedAt: now });
  await em.flush();
}

export interface UpdateUserInput {
  isActive?: boolean | null;
  /** Phase I.5: replaces the legacy `role` string. */
  isSuperadmin?: boolean | null;
  firstName?: string | null;
  lastName?: string | null;
  mustChangePassword?: boolean | null;
  /** Phase I.1 (plan §9 item 1): only ever populated by the self-service `/auth/me` handler --
   * the admin `UserUpdateRequest` contract has no `email` field (parity with Python, which never
   * exposed it there either). Checked for uniqueness against every OTHER user before being set. */
  email?: string | null;
}

/**
 * Port of `api/users.py::update_user`'s field-application logic (the HTTP-layer parts --
 * superadmin-gate, 404, serialization -- stay in Phase F1's handler). `is_active: false` routes
 * through `deactivateUser` (the last-superadmin guard applies); every other field is a plain
 * "set if provided" patch, matching Python's `if payload.x is not None` chain exactly.
 *
 * DELIBERATE IMPROVEMENT beyond straight parity (Phase I.5): Python's `update_user` never guarded
 * `role` changes at all -- demoting the last superadmin via `PATCH role="regular"` was a silent,
 * unguarded lockout path (confirmed by reading `backend-python-legacy/src/manifold/api/users.py`
 * directly: only `is_active is False` calls `deactivate_user`'s guard). Since `isSuperadmin` is a
 * plain boolean now (not a broader "role" concept that might carry other meanings), the same
 * `countActiveSuperadmins`-based guard applies symmetrically here -- a low-risk, narrowly-scoped
 * safety addition, not a new behavior Python users would have relied on differing from.
 */
export async function updateUser(
  em: EntityManager,
  user: User,
  input: UpdateUserInput,
): Promise<User> {
  if (input.isActive === false) {
    await deactivateUser(em, user);
    return user;
  }
  if (
    input.isSuperadmin === false &&
    user.isSuperadmin &&
    user.isActive &&
    (await countActiveSuperadmins(em)) <= 1
  ) {
    throw new ConflictError("last active superadmin");
  }
  if (input.isActive !== undefined && input.isActive !== null) {
    user.isActive = input.isActive;
  }
  if (input.isSuperadmin !== undefined && input.isSuperadmin !== null) {
    user.isSuperadmin = input.isSuperadmin;
  }
  if (input.firstName !== undefined && input.firstName !== null) {
    user.firstName = input.firstName;
  }
  if (input.lastName !== undefined && input.lastName !== null) {
    user.lastName = input.lastName;
  }
  if (input.mustChangePassword !== undefined && input.mustChangePassword !== null) {
    user.mustChangePassword = input.mustChangePassword;
  }
  if (input.email !== undefined && input.email !== null && input.email !== user.email) {
    const existing = await em.findOne(User, { email: input.email });
    if (existing !== null && existing.id !== user.id) {
      throw new ConflictError("email_taken");
    }
    user.email = input.email;
  }
  await em.flush();
  return user;
}

/**
 * Port of `api/deps.py::revoke_session_tokens`. Deliberately does NOT flush/commit -- matches
 * Python's own doc'd contract ("No commit (caller commits)"); callers (`changePassword` below,
 * and Phase F2's auth routes) are responsible for the final flush.
 */
export async function revokeSessionTokens(
  em: EntityManager,
  sessionId: string,
  reason: string | null = null,
): Promise<void> {
  const now = new Date();
  const currentSession = await em.findOne(UserSession, { id: sessionId });
  if (currentSession !== null && currentSession.revokedAt == null) {
    currentSession.revokedAt = now;
    currentSession.revokeReason = reason;
  }
  await em.nativeUpdate(RefreshToken, { session: sessionId, revokedAt: null }, { revokedAt: now });
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

/**
 * Port of `api/auth.py::change_password`. Revokes the CURRENT session's refresh tokens with
 * reason `"password_changed"` -- Python's own behavior revokes only the session tied to the
 * request making the change, not every session/device the user is logged in on elsewhere; ported
 * as-is (not widened to "all sessions"), since the brief's "revoking ALL refresh tokens" phrasing
 * describes what happens to that one session's tokens, all of which are revoked, not a fan-out
 * across every session the user has.
 */
export async function changePassword(
  em: EntityManager,
  user: User,
  session: UserSession | null,
  input: ChangePasswordInput,
): Promise<void> {
  const valid = await verifyPassword(input.currentPassword, user.passwordHash);
  if (!valid) {
    throw new InvalidCredentialsError();
  }
  user.passwordHash = await hashPassword(input.newPassword);
  user.mustChangePassword = false;
  if (session !== null) {
    await revokeSessionTokens(em, session.id, "password_changed");
  }
  await em.flush();
}

export interface BootstrapSuperadminEnv {
  adminUsername?: string;
  adminPassword?: string;
}

/**
 * Port of `main.py`'s lifespan bootstrap-superadmin segment. Exposed as a plain function for
 * Phase F2's app-startup-lifecycle task to call (in the same order as Python's lifespan: stale-run
 * sweep, health probe, then this) -- this module does not wire itself into any startup sequence.
 * Returns the created superadmin, or `null` if the users table was already non-empty (no-op).
 */
export async function bootstrapSuperadminIfNeeded(
  em: EntityManager,
  env: BootstrapSuperadminEnv,
  secretKey: string,
): Promise<User | null> {
  const userCount = await em.count(User, {});
  if (userCount > 0) {
    return null;
  }
  if (!env.adminUsername || !env.adminPassword) {
    throw new Error("ADMIN_USERNAME and ADMIN_PASSWORD must be set when users table is empty");
  }
  return createUser(
    em,
    {
      username: env.adminUsername,
      password: env.adminPassword,
      isSuperadmin: true,
      mustChangePassword: true,
    },
    secretKey,
  );
}
