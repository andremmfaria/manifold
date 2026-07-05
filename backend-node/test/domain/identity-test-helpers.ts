import { randomBytes } from "node:crypto";
import "reflect-metadata";
import type { EntityManager } from "@mikro-orm/core";
import { MikroORM } from "@mikro-orm/sqlite";

import { dekMasterKey, encryptBytes } from "../../src/crypto/encryption.js";
import { withDekContext } from "../../src/crypto/dek-context.js";
import {
  Account,
  AccountIdentifier,
  AccountIdentity,
  AccountIdentityAssertion,
  ProviderConnection,
} from "../../src/entities/accounts.js";
import { Event } from "../../src/entities/events.js";
import { User } from "../../src/entities/users.js";

/**
 * Shared fixtures for the `identity*.test.ts` suite (account-identity.ts + identity-backfill.ts
 * port, plan §8 Phase E tasks 1+6). Mirrors the Python test suites' own helpers
 * (`test_account_identity_matching.py`'s `_make_user`/`_make_connection`/`_make_account_row`,
 * `test_identity_phase6.py`, `test_identity_backfill.py`) closely enough that a reader can
 * cross-reference assertions 1:1.
 *
 * Deliberately builds `User`/`encrypted_dek` by hand with already-exported crypto primitives
 * (`encryptBytes`/`dekMasterKey`) rather than going through `domain/users.ts`'s `createUser` --
 * that would additionally argon2-hash a password on every fixture (needless cost across ~90
 * ported tests) for no parity benefit; Python's own fixture does the same low-level construction
 * (`User(..., password_hash="x", encrypted_dek=svc.encrypt_dek(dek))`), not the full user-creation
 * flow either.
 */

export const SECRET = "test-secret-key-for-unit-tests-only-32chars";
export const VALID_IBAN_A = "GB29NWBK60161331926819";
export const VALID_IBAN_B = "DE89370400440532013000";
export const SORT_CODE = "601613";
export const ACCOUNT_NUM = "31926819";

export async function makeOrm(): Promise<MikroORM> {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [
      User,
      ProviderConnection,
      Account,
      AccountIdentity,
      AccountIdentifier,
      AccountIdentityAssertion,
      Event,
    ],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

export interface TestUser {
  user: User;
  dek: Buffer;
}

/** Insert and return a minimal `User` row with a real (decryptable) `encrypted_dek`. */
export async function makeUser(em: EntityManager): Promise<TestUser> {
  const dek = randomBytes(32);
  const encryptedDek = encryptBytes(dek, dekMasterKey(SECRET));
  const user = em.create(User, {
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "x",
    role: "regular",
    isActive: true,
    mustChangePassword: false,
    encryptedDek,
  } as never);
  await em.flush();
  return { user, dek };
}

export function dekContext<T>(dek: Buffer, fn: () => T): T {
  return withDekContext(dek, fn);
}

export async function makeConnection(
  em: EntityManager,
  testUser: TestUser,
  providerType = "json",
): Promise<ProviderConnection> {
  return dekContext(testUser.dek, async () => {
    const conn = em.create(ProviderConnection, {
      user: testUser.user,
      providerType,
      status: "active",
      authStatus: "connected",
    } as never);
    await em.flush();
    return conn;
  });
}

export interface MakeAccountOptions {
  providerAccountId?: string;
  iban?: string | null;
  sortCode?: string | null;
  accountNumber?: string | null;
  displayName?: string;
  accountType?: string;
  currency?: string;
  createdAt?: Date;
}

export async function makeAccountRow(
  em: EntityManager,
  testUser: TestUser,
  connection: ProviderConnection,
  opts: MakeAccountOptions = {},
): Promise<Account> {
  return dekContext(testUser.dek, async () => {
    const acct = em.create(Account, {
      user: testUser.user,
      providerConnection: connection,
      providerAccountId: opts.providerAccountId ?? `acct-${crypto.randomUUID()}`,
      accountType: opts.accountType ?? "TRANSACTION",
      currency: opts.currency ?? "GBP",
      displayName: opts.displayName ?? "Test Account",
      iban: opts.iban ?? null,
      sortCode: opts.sortCode ?? null,
      accountNumber: opts.accountNumber ?? null,
      isActive: true,
    } as never);
    if (opts.createdAt) {
      acct.createdAt = opts.createdAt;
    }
    await em.flush();
    return acct;
  });
}
