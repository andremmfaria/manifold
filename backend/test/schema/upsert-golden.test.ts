import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";
import { MikroORM } from "@mikro-orm/sqlite";

import { withDekContext } from "../../src/crypto/dek-context.js";
import { legacyDedupHash, tier1IdentityDedupHash } from "../../src/db/dedup.js";
import { upsertEntity } from "../../src/db/upsert.js";
import { Account, AccountIdentity, ProviderConnection } from "../../src/entities/accounts.js";
import { Transaction } from "../../src/entities/transactions.js";
import { User } from "../../src/entities/users.js";

const SECRET_KEY = "dev-secret-key";

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [User, ProviderConnection, Account, AccountIdentity, Transaction],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

async function seedUserAndConnection(em: import("@mikro-orm/core").EntityManager, dek: Buffer) {
  const now = new Date();
  const user = em.create(User, {
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "x",
    isSuperadmin: false,
    isActive: true,
    mustChangePassword: false,
    encryptedDek: Buffer.alloc(0),
    createdAt: now,
    updatedAt: now,
  });
  await em.flush();
  const conn = await withDekContext(dek, async () => {
    const c = em.create(ProviderConnection, {
      user,
      providerType: "json",
      status: "active",
      authStatus: "connected",
      createdAt: now,
      updatedAt: now,
    });
    await em.flush();
    return c;
  });
  return { user, conn };
}

/**
 * Golden case 1 (db-operation-inventory.md): account upsert `created_at` stays pinned to the
 * first insert across a second sync with a changed `display_name` -- `upsertEntity`'s hardcoded
 * `createdAt` exclusion (§13.1 oldest-wins) is the mechanism under test.
 */
test("golden case 1: account upsert created_at immutable, display_name updates", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x11);
    const em = orm.em.fork();
    const { user, conn } = await seedUserAndConnection(em, dek);

    const firstCreatedAt = new Date("2020-01-01T00:00:00Z");
    const secondCreatedAtAttempt = new Date("2025-06-01T00:00:00Z");

    await withDekContext(dek, async () => {
      await upsertEntity(
        em,
        Account,
        {
          user,
          providerConnection: conn,
          providerAccountId: "acct-golden-1",
          accountType: "transaction",
          currency: "GBP",
          displayName: "Original Name",
          isActive: true,
          createdAt: firstCreatedAt,
          updatedAt: firstCreatedAt,
        } as never,
        { conflictFields: ["providerConnection", "providerAccountId"] },
      );
    });

    const afterFirst = await withDekContext(dek, () =>
      orm.em.fork().findOneOrFail(Account, { providerAccountId: "acct-golden-1" }),
    );
    const rowId = afterFirst.id;
    assert.equal(afterFirst.displayName, "Original Name");

    await withDekContext(dek, async () => {
      await upsertEntity(
        em,
        Account,
        {
          user,
          providerConnection: conn,
          providerAccountId: "acct-golden-1",
          accountType: "transaction",
          currency: "GBP",
          displayName: "Updated Name",
          isActive: true,
          createdAt: secondCreatedAtAttempt,
          updatedAt: secondCreatedAtAttempt,
        } as never,
        { conflictFields: ["providerConnection", "providerAccountId"] },
      );
    });

    const afterSecond = await withDekContext(dek, () =>
      orm.em.fork().findOneOrFail(Account, { providerAccountId: "acct-golden-1" }),
    );
    assert.equal(afterSecond.id, rowId, "row_id_stable");
    assert.equal(afterSecond.displayName, "Updated Name", "display_name_updated");
    assert.equal(
      afterSecond.createdAt.toISOString(),
      firstCreatedAt.toISOString(),
      "created_at_unchanged despite a different value in the second upsert payload",
    );
  } finally {
    await orm.close();
  }
});

/**
 * Golden case 2: two accounts sharing a `provider_account_id` under DIFFERENT connections
 * produce 2 distinct rows -- the conflict target is `(provider_connection_id,
 * provider_account_id)`, not `provider_account_id` alone.
 */
test("golden case 2: same provider_account_id under different connections -> 2 distinct rows", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x22);
    const em = orm.em.fork();
    const { user } = await seedUserAndConnection(em, dek);

    const now = new Date();
    const conn2 = await withDekContext(dek, async () => {
      const c = em.create(ProviderConnection, {
        user,
        providerType: "json",
        status: "active",
        authStatus: "connected",
        createdAt: now,
        updatedAt: now,
      });
      await em.flush();
      return c;
    });
    const conn1 = await withDekContext(dek, () =>
      em.findOneOrFail(ProviderConnection, { id: { $ne: conn2.id } }),
    );

    await withDekContext(dek, async () => {
      await upsertEntity(
        em,
        Account,
        {
          user,
          providerConnection: conn1,
          providerAccountId: "shared-provider-account-id",
          accountType: "transaction",
          currency: "GBP",
          isActive: true,
          createdAt: now,
          updatedAt: now,
        } as never,
        { conflictFields: ["providerConnection", "providerAccountId"] },
      );
      await upsertEntity(
        em,
        Account,
        {
          user,
          providerConnection: conn2,
          providerAccountId: "shared-provider-account-id",
          accountType: "transaction",
          currency: "GBP",
          isActive: true,
          createdAt: now,
          updatedAt: now,
        } as never,
        { conflictFields: ["providerConnection", "providerAccountId"] },
      );
    });

    const rows = await withDekContext(dek, () =>
      orm.em.fork().find(Account, { providerAccountId: "shared-provider-account-id" }),
    );
    assert.equal(rows.length, 2);
    assert.notEqual(rows[0].id, rows[1].id);
  } finally {
    await orm.close();
  }
});

/** Golden case 3: legacy MD5 dedup hash format matches Python's `md5(f"{connection_id}:{provider_transaction_id}")` byte-exact. */
test("golden case 3: legacy dedup hash matches Python's md5 formula byte-exact", () => {
  const hash = legacyDedupHash("64e73801-ffa4-40a2-aa98-0c9ed6850eb5", "provider-txn-legacy-1");
  assert.equal(hash, "3fa5b74b77694c91e82ebda69b2f53dd");
  assert.equal(hash.length, 32);
});

/**
 * Golden case 4: a transaction fetched via 2 connections under one identity produces exactly 1
 * row, keyed on `identity_dedup_hash`, counted once -- `upsertEntity` on that conflict target is
 * the mechanism; the two "fetches" are simulated as two upserts with the same tier-1 hash.
 */
test("golden case 4: tier-1 identity dedup collapses two connections' fetches of one transaction into 1 row", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x33);
    const em = orm.em.fork();
    const { user } = await seedUserAndConnection(em, dek);

    const now = new Date();
    // Same owner/DEK scope as the connection set up above -- `em` still has that encrypted
    // ProviderConnection managed in its identity map, so this flush needs an active DEK context
    // too (MikroORM re-derives changesets for every managed entity on every flush, per the F6
    // finding in `test/schema/dek-context.test.ts`).
    const identity = await withDekContext(dek, async () => {
      const created = em.create(AccountIdentity, {
        user,
        origin: "auto",
        createdAt: now,
        updatedAt: now,
      });
      await em.flush();
      return created;
    });

    const identityDedupHash = tier1IdentityDedupHash(
      SECRET_KEY,
      identity.id,
      "provider-txn-tier1-golden",
    );
    assert.equal(identityDedupHash.length, 64);

    await withDekContext(dek, async () => {
      // Connection 1's fetch of this transaction.
      await upsertEntity(
        em,
        Transaction,
        {
          providerTransactionId: "provider-txn-tier1-golden",
          status: "booked",
          dedupHash: legacyDedupHash("conn-1", "provider-txn-tier1-golden"),
          identityDedupHash,
          isRecurringCandidate: false,
          isCrossConnectionDuplicate: false,
          createdAt: now,
          updatedAt: now,
        } as never,
        { conflictFields: ["identityDedupHash"] },
      );
      // Connection 2's fetch of the SAME physical transaction (same identity, same provider txn
      // id) -- must collapse onto the same row via identityDedupHash, not create a second one.
      await upsertEntity(
        em,
        Transaction,
        {
          providerTransactionId: "provider-txn-tier1-golden",
          status: "booked",
          dedupHash: legacyDedupHash("conn-2", "provider-txn-tier1-golden"),
          identityDedupHash,
          isRecurringCandidate: false,
          isCrossConnectionDuplicate: false,
          createdAt: now,
          updatedAt: now,
        } as never,
        { conflictFields: ["identityDedupHash"] },
      );
    });

    const rows = await orm.em.fork().find(Transaction, { identityDedupHash });
    assert.equal(rows.length, 1, "exactly one row, counted once");
  } finally {
    await orm.close();
  }
});
