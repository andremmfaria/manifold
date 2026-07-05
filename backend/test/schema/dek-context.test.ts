import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";
import { MikroORM } from "@mikro-orm/sqlite";

import {
  NoEncryptionContextError,
  requireDek,
  withDekContext,
} from "../../src/crypto/dek-context.js";
import { Account, AccountIdentity, ProviderConnection } from "../../src/entities/accounts.js";
import { User } from "../../src/entities/users.js";

test("requireDek() throws when no DEK context is active (fail-closed, matches Python's RuntimeError)", () => {
  assert.throws(() => requireDek(), NoEncryptionContextError);
  assert.throws(() => requireDek(), /No encryption context set/);
});

test("requireDek() returns the active DEK inside withDekContext, and throws again once it exits", () => {
  const dek = Buffer.alloc(32, 7);
  const seen = withDekContext(dek, () => requireDek());
  assert.equal(seen.toString("hex"), dek.toString("hex"));
  assert.throws(() => requireDek(), NoEncryptionContextError);
});

test("nested/sequential DEK contexts do not leak into each other", () => {
  const dekA = Buffer.alloc(32, 0xaa);
  const dekB = Buffer.alloc(32, 0xbb);
  const seenA = withDekContext(dekA, () => requireDek());
  const seenB = withDekContext(dekB, () => requireDek());
  assert.equal(seenA.toString("hex"), dekA.toString("hex"));
  assert.equal(seenB.toString("hex"), dekB.toString("hex"));
  assert.notEqual(seenA.toString("hex"), seenB.toString("hex"));
});

/**
 * F6 (db-operation-inventory.md): per-owner DEK query loops. A single scope-wide eager query is
 * impossible across mixed owners because decrypt-on-hydrate needs the *specific* owner's DEK --
 * MikroORM's identity map must not leak a decrypted entity across DEK contexts in a per-owner
 * loop (list-connections/list-alarms/dashboard-style handlers, every background-job owner loop).
 *
 * Two real findings from building this test, both now fixed/documented in
 * `src/crypto/encrypted-types.ts`:
 *   1. MikroORM defers encrypted-property serialization to `flush()` time
 *      (`ChangeSetComputer`/`EntityComparator`), not to the synchronous `em.create()` call --
 *      `withDekContext` must wrap `create()` AND the `flush()`/`find()` that actually touches the
 *      DB, in the same call, not just `create()`.
 *   2. Reusing ONE `EntityManager` across two owners' DEK contexts is empirically confirmed to
 *      corrupt data: MikroORM's dirty-checking re-derives a comparison value for every managed
 *      entity on every `flush()`, and without `EncryptedBlobType.compareValues` (this port's
 *      fix), AES-GCM's nondeterministic ciphertext makes every encrypted property look "changed"
 *      on every flush -- which, under a *different* owner's DEK context, silently re-encrypts and
 *      overwrites the first owner's row with the second owner's key. `compareValues` fixes the
 *      false-dirty flagging for same-owner reads, but comparing ciphertext across two *different*
 *      owners' DEKs is fundamentally impossible (decrypting one owner's blob with another owner's
 *      key throws) -- which is exactly why `em.fork()` per owner boundary is not an optimization,
 *      it's the only correct pattern: every write AND read in this test uses a dedicated fork per
 *      owner, never a shared `EntityManager` across two DEK contexts.
 */
test("F6: em.fork() per owner boundary prevents identity-map DEK leakage across owner DEK contexts", async () => {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [User, ProviderConnection, Account, AccountIdentity],
    discovery: { warnWhenNoEntities: false },
  });
  try {
    await orm.schema.create();

    const dekA = Buffer.alloc(32, 0x01);
    const dekB = Buffer.alloc(32, 0x02);
    const now = new Date();

    // Plaintext-only setup (usernames, no encrypted columns) can safely share one EntityManager.
    const usersEm = orm.em.fork();
    const userA = usersEm.create(User, {
      username: "owner-a",
      passwordHash: "x",
      isSuperadmin: false,
      isActive: true,
      mustChangePassword: false,
      encryptedDek: Buffer.alloc(0),
      createdAt: now,
      updatedAt: now,
    });
    const userB = usersEm.create(User, {
      username: "owner-b",
      passwordHash: "x",
      isSuperadmin: false,
      isActive: true,
      mustChangePassword: false,
      encryptedDek: Buffer.alloc(0),
      createdAt: now,
      updatedAt: now,
    });
    await usersEm.flush();

    // Owner A: dedicated fork for its entire write (connection + account), under dekA throughout.
    const emA = orm.em.fork();
    const accountAId = await withDekContext(dekA, async () => {
      const userARef = emA.getReference(User, userA.id);
      const connA = emA.create(ProviderConnection, {
        user: userARef,
        providerType: "json",
        status: "active",
        authStatus: "connected",
        createdAt: now,
        updatedAt: now,
      });
      const account = emA.create(Account, {
        user: userARef,
        providerConnection: connA,
        providerAccountId: "acct-a",
        accountType: "transaction",
        currency: "GBP",
        displayName: "Owner A Account",
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });
      await emA.flush();
      return account.id;
    });

    // Owner B: a SEPARATE dedicated fork, under dekB throughout -- never shares emA's identity map.
    const emB = orm.em.fork();
    const accountBId = await withDekContext(dekB, async () => {
      const userBRef = emB.getReference(User, userB.id);
      const connB = emB.create(ProviderConnection, {
        user: userBRef,
        providerType: "json",
        status: "active",
        authStatus: "connected",
        createdAt: now,
        updatedAt: now,
      });
      const account = emB.create(Account, {
        user: userBRef,
        providerConnection: connB,
        providerAccountId: "acct-b",
        accountType: "transaction",
        currency: "GBP",
        displayName: "Owner B Account",
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });
      await emB.flush();
      return account.id;
    });

    // The guarded read pattern this port requires: a fresh EntityManager per owner boundary.
    const emReadA = orm.em.fork();
    const emReadB = orm.em.fork();
    const acctA = await withDekContext(dekA, () =>
      emReadA.findOneOrFail(Account, { id: accountAId }),
    );
    const acctB = await withDekContext(dekB, () =>
      emReadB.findOneOrFail(Account, { id: accountBId }),
    );
    assert.equal(acctA.displayName, "Owner A Account");
    assert.equal(acctB.displayName, "Owner B Account");

    // No stale-plaintext leak: re-reading owner A's account in a THIRD fork, still under dekA,
    // must still see owner A's own correct plaintext (not owner B's, not stale/garbage) --
    // confirms the earlier reads/writes never corrupted the underlying row.
    const emReadAAgain = orm.em.fork();
    const acctAAgain = await withDekContext(dekA, () =>
      emReadAAgain.findOneOrFail(Account, { id: accountAId }),
    );
    assert.equal(acctAAgain.displayName, "Owner A Account");

    // Cross-context read must fail loudly: owner A's row decrypted under owner B's DEK is a
    // different key -> AES-GCM auth tag mismatch -> throws, never a silent wrong/garbage read.
    const emCrossCheck = orm.em.fork();
    await assert.rejects(async () => {
      await withDekContext(dekB, () => emCrossCheck.findOneOrFail(Account, { id: accountAId }));
    });
  } finally {
    await orm.close();
  }
});
