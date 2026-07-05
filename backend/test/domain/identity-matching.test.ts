import assert from "node:assert/strict";
import test from "node:test";

import { withDekContext } from "../../src/crypto/dek-context.js";
import {
  extractIdentifiers,
  mergeIdentities,
  resolveAccountIdentity,
} from "../../src/domain/account-identity.js";
import {
  Account,
  AccountIdentifier,
  AccountIdentity,
  AccountIdentityAssertion,
} from "../../src/entities/accounts.js";
import { Event } from "../../src/entities/events.js";
import {
  ACCOUNT_NUM,
  SECRET,
  SORT_CODE,
  VALID_IBAN_A,
  VALID_IBAN_B,
  makeAccountRow,
  makeConnection,
  makeOrm,
  makeUser,
} from "./identity-test-helpers.js";
import type { TestUser } from "./identity-test-helpers.js";

/**
 * Port of `backend/tests/unit/test_account_identity_matching.py` (10 tests) -- Phase 3 acceptance
 * tests for account-identity matching + merge, run against a real in-memory sqlite ORM so they
 * exercise real unique-constraint / savepoint-race behavior, not a mock.
 */

async function resolve(
  em: import("@mikro-orm/core").EntityManager,
  testUser: TestUser,
  account: Account,
  data: Parameters<typeof extractIdentifiers>[0],
): Promise<void> {
  await withDekContext(testUser.dek, async () => {
    const rows = extractIdentifiers(data, testUser.user.id, "json", SECRET);
    await resolveAccountIdentity(em, account, rows, testUser.user.id);
    await em.flush();
  });
}

test("golden case 8a: same account via two connections shares identity", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const connA = await makeConnection(em, testUser);
    const connB = await makeConnection(em, testUser);

    const acctA = await makeAccountRow(em, testUser, connA, { iban: VALID_IBAN_A });
    const acctB = await makeAccountRow(em, testUser, connB, { iban: VALID_IBAN_A });

    const data = {
      providerAccountId: "x",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_A,
    };
    await resolve(em, testUser, acctA, data);
    await resolve(em, testUser, acctB, data);

    assert.notEqual(acctA.identity, null);
    assert.equal(String(acctA.identity!.id), String(acctB.identity!.id));

    const identities = await em.find(AccountIdentity, {
      user: testUser.user.id,
      mergedInto: null,
    } as never);
    assert.equal(identities.length, 1);
  } finally {
    await orm.close();
  }
});

test("reconnection (regenerated provider_account_id) resolves to same identity", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const connOld = await makeConnection(em, testUser);
    const connNew = await makeConnection(em, testUser);

    const acctOld = await makeAccountRow(em, testUser, connOld, {
      providerAccountId: "old",
      iban: VALID_IBAN_A,
    });
    const acctNew = await makeAccountRow(em, testUser, connNew, {
      providerAccountId: "new",
      iban: VALID_IBAN_A,
    });

    await resolve(em, testUser, acctOld, {
      providerAccountId: "old",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_A,
    });
    await resolve(em, testUser, acctNew, {
      providerAccountId: "new",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_A,
    });

    assert.notEqual(acctOld.identity, null);
    assert.equal(String(acctOld.identity!.id), String(acctNew.identity!.id));
  } finally {
    await orm.close();
  }
});

test("gains IBAN on second sync: no orphan, identity unchanged, both identifiers attached", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const conn = await makeConnection(em, testUser);
    const acct = await makeAccountRow(em, testUser, conn, {
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });

    await resolve(em, testUser, acct, {
      providerAccountId: "x",
      accountType: "TRANSACTION",
      currency: "GBP",
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });
    const identityAfterSync1 = String(acct.identity!.id);
    assert.notEqual(identityAfterSync1, undefined);

    await resolve(em, testUser, acct, {
      providerAccountId: "x",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_A,
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });

    assert.equal(String(acct.identity!.id), identityAfterSync1);

    const identifiers = await em.find(AccountIdentifier, {
      identity: identityAfterSync1,
      retiredAt: null,
    } as never);
    const types = new Set(identifiers.map((i) => i.idType));
    assert.ok(types.has("scan"));
    assert.ok(types.has("iban"));

    const identities = await em.find(AccountIdentity, {
      user: testUser.user.id,
      mergedInto: null,
    } as never);
    assert.equal(identities.length, 1);
  } finally {
    await orm.close();
  }
});

test("multi-identity merge: SCAN-only + IBAN-only + bridge account -> 1 identity, master = oldest", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const connA = await makeConnection(em, testUser);
    const connB = await makeConnection(em, testUser);
    const connBridge = await makeConnection(em, testUser);

    const earlier = new Date(Date.now() - 2 * 86400_000);
    const later = new Date(Date.now() - 1 * 86400_000);

    const acctScan = await makeAccountRow(em, testUser, connA, {
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
      createdAt: earlier,
    });
    const acctIban = await makeAccountRow(em, testUser, connB, {
      iban: VALID_IBAN_A,
      createdAt: later,
    });

    await resolve(em, testUser, acctScan, {
      providerAccountId: "x",
      accountType: "TRANSACTION",
      currency: "GBP",
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });
    await resolve(em, testUser, acctIban, {
      providerAccountId: "y",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_A,
    });

    assert.notEqual(acctScan.identity, null);
    assert.notEqual(acctIban.identity, null);
    assert.notEqual(String(acctScan.identity!.id), String(acctIban.identity!.id));

    const acctBridge = await makeAccountRow(em, testUser, connBridge, {
      iban: VALID_IBAN_A,
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });
    await resolve(em, testUser, acctBridge, {
      providerAccountId: "z",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_A,
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });

    // Full-entity Account reads touch encrypted columns (accountType/currency/iban/...) during
    // MikroORM's change-tracking snapshot, so they need an active DEK context even though this
    // test only reads the (unencrypted) `identity` FK -- matches this codebase's own convention
    // (`test/schema/dek-context.test.ts`), not a workaround specific to this file.
    const [scanIdRow, ibanIdRow] = await withDekContext(testUser.dek, () =>
      Promise.all([
        em.findOneOrFail(Account, { id: acctScan.id }),
        em.findOneOrFail(Account, { id: acctIban.id }),
      ]),
    );
    assert.notEqual(scanIdRow.identity, null);
    assert.equal(String(scanIdRow.identity!.id), String(ibanIdRow.identity!.id));
    assert.equal(String(acctBridge.identity!.id), String(scanIdRow.identity!.id));

    const live = await em.find(AccountIdentity, {
      user: testUser.user.id,
      mergedInto: null,
    } as never);
    assert.equal(live.length, 1);
    assert.equal(String(live[0].masterAccount!.id), String(acctScan.id));

    const events = await withDekContext(testUser.dek, () =>
      em.find(Event, { eventType: "identity_merged", user: testUser.user.id } as never),
    );
    assert.ok(events.length >= 1);
  } finally {
    await orm.close();
  }
});

test("cross-identity accrete conflict triggers merge (not silent skip)", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const connA = await makeConnection(em, testUser);
    const connB = await makeConnection(em, testUser);

    const acctA = await makeAccountRow(em, testUser, connA, {
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });
    const acctB = await makeAccountRow(em, testUser, connB, { iban: VALID_IBAN_A });

    await resolve(em, testUser, acctA, {
      providerAccountId: "a",
      accountType: "TRANSACTION",
      currency: "GBP",
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });
    await resolve(em, testUser, acctB, {
      providerAccountId: "b",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_A,
    });

    const identityA = String(acctA.identity!.id);
    const identityB = String(acctB.identity!.id);
    assert.notEqual(identityA, identityB);

    await resolve(em, testUser, acctB, {
      providerAccountId: "b",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_A,
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });

    const acctARefetched = await withDekContext(testUser.dek, () =>
      em.findOneOrFail(Account, { id: acctA.id }),
    );
    assert.equal(String(acctARefetched.identity!.id), String(acctB.identity!.id));

    const live = await em.find(AccountIdentity, {
      user: testUser.user.id,
      mergedInto: null,
    } as never);
    assert.equal(live.length, 1);
  } finally {
    await orm.close();
  }
});

test("disjoint-no-bridge stays two identities", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const connA = await makeConnection(em, testUser);
    const connB = await makeConnection(em, testUser);

    const acctA = await makeAccountRow(em, testUser, connA, {
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });
    const acctB = await makeAccountRow(em, testUser, connB, { iban: VALID_IBAN_B });

    await resolve(em, testUser, acctA, {
      providerAccountId: "a",
      accountType: "TRANSACTION",
      currency: "GBP",
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });
    await resolve(em, testUser, acctB, {
      providerAccountId: "b",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_B,
    });

    assert.notEqual(String(acctA.identity!.id), String(acctB.identity!.id));

    const live = await em.find(AccountIdentity, {
      user: testUser.user.id,
      mergedInto: null,
    } as never);
    assert.equal(live.length, 2);
  } finally {
    await orm.close();
  }
});

test("golden case 8b: retire-don't-delete on merge collision (mergeIdentities direct call)", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const connA = await makeConnection(em, testUser);
    const connB = await makeConnection(em, testUser);

    const acctA = await makeAccountRow(em, testUser, connA, { iban: VALID_IBAN_A });
    const acctB = await makeAccountRow(em, testUser, connB, {
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });

    await resolve(em, testUser, acctA, {
      providerAccountId: "a",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_A,
    });
    await resolve(em, testUser, acctB, {
      providerAccountId: "b",
      accountType: "TRANSACTION",
      currency: "GBP",
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });

    const identityA = String(acctA.identity!.id);
    const identityB = String(acctB.identity!.id);
    assert.notEqual(identityA, identityB);

    const scanRow = await em.findOneOrFail(AccountIdentifier, {
      identity: identityB,
      idType: "scan",
      retiredAt: null,
    } as never);
    const ibanARow = await em.findOneOrFail(AccountIdentifier, {
      identity: identityA,
      idType: "iban",
      retiredAt: null,
    } as never);

    await withDekContext(testUser.dek, async () => {
      await mergeIdentities(em, identityA, [identityB], "auto", testUser.user.id);
      await em.flush();
    });

    const scanAfter = await em.findOneOrFail(AccountIdentifier, { id: scanRow.id });
    assert.notEqual(scanAfter, null, "loser SCAN row must NOT be hard-deleted");
    assert.equal(String(scanAfter.identity.id), identityA, "SCAN row re-pointed to survivor");
    assert.equal(String(scanAfter.mergedFromIdentity!.id), identityB, "provenance stamped");

    const ibanAAfter = await em.findOneOrFail(AccountIdentifier, { id: ibanARow.id });
    assert.equal(ibanAAfter.retiredAt, null, "survivor IBAN row remains active");
    assert.equal(String(ibanAAfter.identity.id), identityA);

    const loserIdentity = await em.findOneOrFail(AccountIdentity, { id: identityB });
    assert.equal(String(loserIdentity.mergedInto!.id), identityA);
    assert.notEqual(loserIdentity.mergedAt, null);
  } finally {
    await orm.close();
  }
});

test("golden case 9: do_not_merge suppresses bridge merge", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const connA = await makeConnection(em, testUser);
    const connB = await makeConnection(em, testUser);
    const connBridge = await makeConnection(em, testUser);

    const acctScan = await makeAccountRow(em, testUser, connA, {
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });
    const acctIban = await makeAccountRow(em, testUser, connB, { iban: VALID_IBAN_A });

    await resolve(em, testUser, acctScan, {
      providerAccountId: "a",
      accountType: "TRANSACTION",
      currency: "GBP",
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });
    await resolve(em, testUser, acctIban, {
      providerAccountId: "b",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_A,
    });

    const identityScan = String(acctScan.identity!.id);
    const identityIban = String(acctIban.identity!.id);
    assert.notEqual(identityScan, identityIban);

    const aCanonical =
      String(acctScan.id) < String(acctIban.id) ? String(acctScan.id) : String(acctIban.id);
    const bCanonical =
      String(acctScan.id) < String(acctIban.id) ? String(acctIban.id) : String(acctScan.id);
    // Any `em.flush()` re-derives changesets for every managed entity in the identity map --
    // including the already-loaded (encrypted) Account rows -- so this needs an active DEK
    // context too, per `test/schema/dek-context.test.ts`'s F6 finding.
    await withDekContext(testUser.dek, async () => {
      em.create(AccountIdentityAssertion, {
        user: testUser.user,
        kind: "do_not_merge",
        accountA: em.getReference(Account, aCanonical),
        accountB: em.getReference(Account, bCanonical),
      } as never);
      await em.flush();
    });

    const acctBridge = await makeAccountRow(em, testUser, connBridge, {
      iban: VALID_IBAN_A,
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });
    await resolve(em, testUser, acctBridge, {
      providerAccountId: "c",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_A,
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });

    const [scanAfter, ibanAfter] = await withDekContext(testUser.dek, () =>
      Promise.all([
        em.findOneOrFail(Account, { id: acctScan.id }),
        em.findOneOrFail(Account, { id: acctIban.id }),
      ]),
    );
    assert.equal(String(scanAfter.identity!.id), identityScan);
    assert.equal(String(ibanAfter.identity!.id), identityIban);

    const live = await em.find(AccountIdentity, {
      user: testUser.user.id,
      mergedInto: null,
    } as never);
    const liveIds = new Set(live.map((i) => String(i.id)));
    assert.ok(liveIds.has(identityScan));
    assert.ok(liveIds.has(identityIban));
  } finally {
    await orm.close();
  }
});

test("zero-identifier account: no identity assigned, no crash, no orphan identity row", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const conn = await makeConnection(em, testUser);
    const acct = await makeAccountRow(em, testUser, conn);

    await resolve(em, testUser, acct, {
      providerAccountId: "x",
      accountType: "TRANSACTION",
      currency: "GBP",
    });

    assert.equal(acct.identity ?? null, null);

    const identities = await em.find(AccountIdentity, { user: testUser.user.id } as never);
    assert.deepEqual(identities, []);
  } finally {
    await orm.close();
  }
});
