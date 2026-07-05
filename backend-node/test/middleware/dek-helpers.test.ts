import assert from "node:assert/strict";
import test from "node:test";

import { NoEncryptionContextError } from "../../src/crypto/dek-context.js";
import { getUserDek, withMasterDek, withUserDek, OwnerMissingError } from "../../src/auth/dek.js";
import { queryPerOwner } from "../../src/auth/scope.js";
import { Account, ProviderConnection } from "../../src/entities/accounts.js";
import { InstanceEmailSettings } from "../../src/entities/instance.js";
import { User } from "../../src/entities/users.js";
import { SECRET_KEY, makeOrm, makeUser } from "./test-helpers.js";

async function seedAccount(
  orm: Awaited<ReturnType<typeof makeOrm>>,
  userId: string,
  displayName: string,
): Promise<string> {
  return withUserDek(orm.em, userId, SECRET_KEY, async (em) => {
    const now = new Date();
    const userRef = em.getReference(User, userId);
    const conn = em.create(ProviderConnection, {
      user: userRef,
      providerType: "json",
      status: "active",
      authStatus: "connected",
      createdAt: now,
      updatedAt: now,
    });
    const account = em.create(Account, {
      user: userRef,
      providerConnection: conn,
      providerAccountId: `acct-${displayName}`,
      accountType: "transaction",
      currency: "GBP",
      displayName,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    await em.flush();
    return account.id;
  });
}

// ---------------------------------------------------------------------------
// Golden 21: "Encrypted col needs DEK — read Account.iban outside DEK context → throws; inside
// correct owner DEK → plaintext; wrong DEK → AES-GCM auth failure."
// ---------------------------------------------------------------------------

test("golden 21a: reading an encrypted column with no DEK context active throws NoEncryptionContextError", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const accountId = await seedAccount(orm, user.id, "Golden21 Account");

    const em = orm.em.fork();
    await assert.rejects(
      () => em.findOneOrFail(Account, { id: accountId }),
      NoEncryptionContextError,
    );
  } finally {
    await orm.close();
  }
});

test("golden 21b: reading inside the correct owner's DEK context returns plaintext", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const accountId = await seedAccount(orm, user.id, "Golden21 Account");

    const displayName = await withUserDek(orm.em, user.id, SECRET_KEY, async (em) => {
      const account = await em.findOneOrFail(Account, { id: accountId });
      return account.displayName;
    });
    assert.equal(displayName, "Golden21 Account");
  } finally {
    await orm.close();
  }
});

test("golden 21c: reading under the WRONG owner's DEK fails with an AES-GCM auth-tag error, never silently wrong plaintext", async () => {
  const orm = await makeOrm();
  try {
    const ownerA = await makeUser(orm);
    const ownerB = await makeUser(orm);
    const accountId = await seedAccount(orm, ownerA.id, "Owner A's Account");

    await assert.rejects(async () => {
      await withUserDek(orm.em, ownerB.id, SECRET_KEY, async (em) => {
        // Deliberately read owner A's row while B's DEK context is active.
        await em.findOneOrFail(Account, { id: accountId });
      });
    });
  } finally {
    await orm.close();
  }
});

test('withUserDek throws OwnerMissingError for a non-existent user id (fail-closed, matches `RuntimeError("owner missing")`)', async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    await assert.rejects(
      () => getUserDek(em, "00000000-0000-0000-0000-000000000000", SECRET_KEY),
      OwnerMissingError,
    );
  } finally {
    await orm.close();
  }
});

// ---------------------------------------------------------------------------
// Golden 22: "Master-DEK vs user-DEK boundary — InstanceEmailSettings.config (EncryptedJSON)
// decrypts under master DEK; per-user account fields under user DEK; cross-use fails."
// ---------------------------------------------------------------------------

test("golden 22a: InstanceEmailSettings.config round-trips correctly under the master DEK", async () => {
  const orm = await makeOrm();
  try {
    const config = { transport: "smtp", host: "smtp.example.test" };
    await withMasterDek(SECRET_KEY, async () => {
      const em = orm.em.fork();
      em.create(InstanceEmailSettings, {
        id: "default",
        provider: "smtp",
        config,
        isConfigured: true,
      });
      await em.flush();
    });

    const reread = await withMasterDek(SECRET_KEY, async () => {
      const em = orm.em.fork();
      const row = await em.findOneOrFail(InstanceEmailSettings, { id: "default" });
      return row.config;
    });
    assert.deepEqual(reread, config);
  } finally {
    await orm.close();
  }
});

test("golden 22b: master-DEK-encrypted data cannot be read as if it were user-DEK data, and vice versa", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);

    const emSetup = orm.em.fork();
    await withMasterDek(SECRET_KEY, async () => {
      emSetup.create(InstanceEmailSettings, {
        id: "default",
        provider: "smtp",
        config: { a: 1 },
        isConfigured: true,
      });
      await emSetup.flush();
    });

    // Reading the master-DEK row under the user's own DEK context must fail, not silently
    // decrypt garbage.
    await assert.rejects(async () => {
      await withUserDek(orm.em, user.id, SECRET_KEY, async (em) => {
        await em.findOneOrFail(InstanceEmailSettings, { id: "default" });
      });
    });

    const accountId = await seedAccount(orm, user.id, "Golden22 Account");
    // And the converse: reading the user's encrypted account row under the master DEK must fail.
    await assert.rejects(async () => {
      await withMasterDek(SECRET_KEY, async () => {
        const em = orm.em.fork();
        await em.findOneOrFail(Account, { id: accountId });
      });
    });
  } finally {
    await orm.close();
  }
});

// ---------------------------------------------------------------------------
// F6 acceptance (plan §8 Phase F0): per-owner DEK query-merge utility (`auth/scope.ts::
// queryPerOwner`) forks per owner boundary -- decrypt under owner A, then owner B, in the same
// "request" lifecycle, asserting no stale-plaintext leak and no cross-context read succeeds
// silently.
// ---------------------------------------------------------------------------

test("queryPerOwner: merges rows across two owners, each decrypted under its own forked DEK context", async () => {
  const orm = await makeOrm();
  try {
    const ownerA = await makeUser(orm);
    const ownerB = await makeUser(orm);
    const accountAId = await seedAccount(orm, ownerA.id, "Owner A Account");
    const accountBId = await seedAccount(orm, ownerB.id, "Owner B Account");

    const em = orm.em.fork();
    const rows = await queryPerOwner(
      em,
      [ownerA.id, ownerB.id],
      SECRET_KEY,
      async (ownerEm, ownerId) => {
        // Scoped to this owner's own rows -- a per-owner list handler would filter the same way;
        // an unfiltered query here would try to decrypt the OTHER owner's row under this owner's
        // DEK and throw, which is exactly the failure mode this utility exists to avoid.
        const accounts = await ownerEm.find(Account, { user: ownerId });
        return accounts.map((a) => a.displayName);
      },
    );

    assert.deepEqual(new Set(rows), new Set(["Owner A Account", "Owner B Account"]));
    void accountAId;
    void accountBId;
  } finally {
    await orm.close();
  }
});
