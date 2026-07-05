import assert from "node:assert/strict";
import test from "node:test";

import { withDekContext } from "../../src/crypto/dek-context.js";
import {
  IDENTITY_AGGREGATION_ENABLED,
  extractIdentifiers,
  mergeAccounts,
  resolveAccountIdentity,
  suggestMerges,
  unmergeAccount,
  writeAssertion,
} from "../../src/domain/account-identity.js";
import {
  Account,
  AccountIdentifier,
  AccountIdentity,
  AccountIdentityAssertion,
} from "../../src/entities/accounts.js";
import {
  ACCOUNT_NUM,
  SECRET,
  SORT_CODE,
  VALID_IBAN_A,
  makeAccountRow,
  makeConnection,
  makeOrm,
  makeUser,
} from "./identity-test-helpers.js";
import type { TestUser } from "./identity-test-helpers.js";

/**
 * Port of `backend/tests/unit/test_identity_phase6.py` (7 tests) -- manual merge, unmerge,
 * suggestions, and the aggregation gate. `mergeAccounts`/`unmergeAccount` are this port's function
 * form of Python's `IdentityMergeService.merge`/`IdentityUnmergeService.unmerge` (see
 * `account-identity.ts`'s doc comment for why this codebase ports them as functions, not classes).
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

test("aggregation gate is disabled (Phase 5 must flip IDENTITY_AGGREGATION_ENABLED before True)", () => {
  assert.equal(IDENTITY_AGGREGATION_ENABLED, false);
});

test("merge: two zero-identifier (Wise-style) accounts get a shared identity", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const conn = await makeConnection(em, testUser);

    const t0 = new Date("2024-01-01T00:00:00Z");
    const t1 = new Date("2024-01-02T00:00:00Z");
    const acctA = await makeAccountRow(em, testUser, conn, {
      providerAccountId: "wise-a",
      createdAt: t0,
    });
    const acctB = await makeAccountRow(em, testUser, conn, {
      providerAccountId: "wise-b",
      createdAt: t1,
    });

    assert.equal(acctA.identity ?? null, null);
    assert.equal(acctB.identity ?? null, null);

    const survivorId = await withDekContext(testUser.dek, async () => {
      const id = await mergeAccounts(em, testUser.user.id, [String(acctA.id), String(acctB.id)]);
      await em.flush();
      return id;
    });

    const [aRow, bRow] = await withDekContext(testUser.dek, () =>
      Promise.all([
        em.findOneOrFail(Account, { id: acctA.id }),
        em.findOneOrFail(Account, { id: acctB.id }),
      ]),
    );
    assert.notEqual(aRow.identity, null);
    assert.notEqual(bRow.identity, null);
    assert.equal(String(aRow.identity!.id), String(bRow.identity!.id));
    assert.equal(String(aRow.identity!.id), survivorId);

    const identity = await em.findOneOrFail(AccountIdentity, { id: survivorId });
    assert.equal(String(identity.masterAccount!.id), String(acctA.id));
    assert.equal(identity.origin, "manual");

    const aCan = String(acctA.id) < String(acctB.id) ? String(acctA.id) : String(acctB.id);
    const bCan = String(acctA.id) < String(acctB.id) ? String(acctB.id) : String(acctA.id);
    const assertion = await em.findOne(AccountIdentityAssertion, {
      user: testUser.user.id,
      kind: "same",
      accountA: aCan,
      accountB: bCan,
    } as never);
    assert.notEqual(assertion, null);
  } finally {
    await orm.close();
  }
});

test("merge: do_not_merge pair is deleted before writing same", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const conn = await makeConnection(em, testUser);
    const acctA = await makeAccountRow(em, testUser, conn, { providerAccountId: "a" });
    const acctB = await makeAccountRow(em, testUser, conn, { providerAccountId: "b" });

    await withDekContext(testUser.dek, () =>
      writeAssertion(em, testUser.user.id, "do_not_merge", String(acctA.id), String(acctB.id)),
    );

    await withDekContext(testUser.dek, async () => {
      await mergeAccounts(em, testUser.user.id, [String(acctA.id), String(acctB.id)]);
      await em.flush();
    });

    const aCan = String(acctA.id) < String(acctB.id) ? String(acctA.id) : String(acctB.id);
    const bCan = String(acctA.id) < String(acctB.id) ? String(acctB.id) : String(acctA.id);

    const dnm = await em.findOne(AccountIdentityAssertion, {
      user: testUser.user.id,
      kind: "do_not_merge",
      accountA: aCan,
      accountB: bCan,
    } as never);
    assert.equal(dnm, null);

    const same = await em.findOne(AccountIdentityAssertion, {
      user: testUser.user.id,
      kind: "same",
      accountA: aCan,
      accountB: bCan,
    } as never);
    assert.notEqual(same, null);
  } finally {
    await orm.close();
  }
});

test("golden case 11: unmerge bridge account retained, resurrected identity (headline §13.4 test)", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const conn = await makeConnection(em, testUser);

    const t0 = new Date("2024-01-01T00:00:00Z");
    const t1 = new Date("2024-01-02T00:00:00Z");
    const t2 = new Date("2024-01-03T00:00:00Z");

    const acctA = await makeAccountRow(em, testUser, conn, {
      providerAccountId: "acct-scan",
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
      createdAt: t0,
    });
    await resolve(em, testUser, acctA, {
      providerAccountId: "acct-scan",
      accountType: "TRANSACTION",
      currency: "GBP",
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });
    const identityAId = String(acctA.identity!.id);

    const acctB = await makeAccountRow(em, testUser, conn, {
      providerAccountId: "acct-iban",
      iban: VALID_IBAN_A,
      createdAt: t1,
    });
    await resolve(em, testUser, acctB, {
      providerAccountId: "acct-iban",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_A,
    });
    const identityBId = String(acctB.identity!.id);
    assert.notEqual(identityBId, identityAId);

    const acctBridge = await makeAccountRow(em, testUser, conn, {
      providerAccountId: "acct-bridge",
      iban: VALID_IBAN_A,
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
      createdAt: t2,
    });
    await resolve(em, testUser, acctBridge, {
      providerAccountId: "acct-bridge",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_A,
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });

    // After bridge sync: all three accounts share identity A.
    const [aAfter, bAfter, bridgeAfter] = await withDekContext(testUser.dek, () =>
      Promise.all([
        em.findOneOrFail(Account, { id: acctA.id }),
        em.findOneOrFail(Account, { id: acctB.id }),
        em.findOneOrFail(Account, { id: acctBridge.id }),
      ]),
    );
    assert.equal(String(aAfter.identity!.id), identityAId);
    assert.equal(
      String(bAfter.identity!.id),
      identityAId,
      "acct_b must be on identity_a after bridge sync",
    );
    assert.equal(String(bridgeAfter.identity!.id), identityAId);

    const identityB = await em.findOneOrFail(AccountIdentity, { id: identityBId });
    assert.equal(
      String(identityB.mergedInto!.id),
      identityAId,
      "identity B must be tombstoned into A",
    );

    const ibanIdentifier = await em.findOneOrFail(AccountIdentifier, {
      user: testUser.user.id,
      idType: "iban",
    } as never);
    assert.equal(String(ibanIdentifier.identity.id), identityAId);
    assert.equal(String(ibanIdentifier.mergedFromIdentity!.id), identityBId);

    // --- Unmerge acct_b from the merged identity ---
    const caveat = await withDekContext(testUser.dek, async () => {
      const result = await unmergeAccount(em, testUser.user.id, String(acctB.id), SECRET);
      await em.flush();
      return result;
    });
    assert.ok(typeof caveat === "string" && caveat.length > 0);

    const [bIdPost, bridgeIdPost] = await withDekContext(testUser.dek, () =>
      Promise.all([
        em.findOneOrFail(Account, { id: acctB.id }),
        em.findOneOrFail(Account, { id: acctBridge.id }),
      ]),
    );
    assert.equal(
      String(bIdPost.identity!.id),
      identityBId,
      "acct_b must be on resurrected identity_b",
    );

    const identityBAfter = await em.findOneOrFail(AccountIdentity, { id: identityBId });
    assert.equal(identityBAfter.mergedInto ?? null, null, "identity B tombstone must be cleared");
    assert.equal(identityBAfter.mergedAt ?? null, null);

    const ibanIdentifier2 = await em.findOneOrFail(AccountIdentifier, {
      user: testUser.user.id,
      idType: "iban",
      retiredAt: null,
    } as never);
    assert.equal(
      String(ibanIdentifier2.identity.id),
      identityBId,
      "IBAN identifier re-pointed to resurrected B",
    );
    assert.equal(ibanIdentifier2.mergedFromIdentity ?? null, null, "merged_from_identity cleared");

    assert.equal(String(bridgeIdPost.identity!.id), identityAId, "bridge account stays with A");

    const aCan =
      String(acctB.id) < String(acctBridge.id) ? String(acctB.id) : String(acctBridge.id);
    const bCan =
      String(acctB.id) < String(acctBridge.id) ? String(acctBridge.id) : String(acctB.id);
    const dnm = await em.findOne(AccountIdentityAssertion, {
      user: testUser.user.id,
      kind: "do_not_merge",
      accountA: aCan,
      accountB: bCan,
    } as never);
    assert.notEqual(dnm, null, "do_not_merge written between acct_b and acct_bridge");

    // --- Step 5: subsequent bridge sync does NOT re-merge (step-0 honored) ---
    await resolve(em, testUser, acctBridge, {
      providerAccountId: "acct-bridge",
      accountType: "TRANSACTION",
      currency: "GBP",
      iban: VALID_IBAN_A,
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
    });

    const [bFinal, bridgeFinal] = await withDekContext(testUser.dek, () =>
      Promise.all([
        em.findOneOrFail(Account, { id: acctB.id }),
        em.findOneOrFail(Account, { id: acctBridge.id }),
      ]),
    );
    assert.equal(
      String(bFinal.identity!.id),
      identityBId,
      "acct_b must not be re-merged after unmerge",
    );
    assert.equal(String(bridgeFinal.identity!.id), identityAId);
  } finally {
    await orm.close();
  }
});

test("suggestions: do_not_merge pairs suppressed", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const conn = await makeConnection(em, testUser);

    const acctA = await makeAccountRow(em, testUser, conn, {
      providerAccountId: "sug-a",
      displayName: "My Savings",
      accountType: "SAVINGS",
      currency: "GBP",
    });
    const acctB = await makeAccountRow(em, testUser, conn, {
      providerAccountId: "sug-b",
      displayName: "My Savings",
      accountType: "SAVINGS",
      currency: "GBP",
    });

    const suggestionsBefore = await withDekContext(testUser.dek, () =>
      suggestMerges(em, testUser.user.id),
    );
    const hasPairBefore = suggestionsBefore.some(
      (s) =>
        [String(acctA.id), String(acctB.id)].includes(s.accountAId) &&
        [String(acctA.id), String(acctB.id)].includes(s.accountBId),
    );
    assert.ok(hasPairBefore, "expected suggestion before do_not_merge");

    await withDekContext(testUser.dek, () =>
      writeAssertion(em, testUser.user.id, "do_not_merge", String(acctA.id), String(acctB.id)),
    );

    const suggestionsAfter = await withDekContext(testUser.dek, () =>
      suggestMerges(em, testUser.user.id),
    );
    const hasPairAfter = suggestionsAfter.some(
      (s) =>
        [String(acctA.id), String(acctB.id)].includes(s.accountAId) &&
        [String(acctA.id), String(acctB.id)].includes(s.accountBId),
    );
    assert.ok(!hasPairAfter, "do_not_merge pair must be suppressed from suggestions");
  } finally {
    await orm.close();
  }
});

test("suggestions: already-merged pair not surfaced", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const conn = await makeConnection(em, testUser);

    const acctA = await makeAccountRow(em, testUser, conn, {
      providerAccountId: "mg-a",
      displayName: "Test Bank",
      accountType: "TRANSACTION",
      currency: "GBP",
    });
    const acctB = await makeAccountRow(em, testUser, conn, {
      providerAccountId: "mg-b",
      displayName: "Test Bank",
      accountType: "TRANSACTION",
      currency: "GBP",
    });

    await withDekContext(testUser.dek, async () => {
      await mergeAccounts(em, testUser.user.id, [String(acctA.id), String(acctB.id)]);
      await em.flush();
    });

    const suggestions = await withDekContext(testUser.dek, () =>
      suggestMerges(em, testUser.user.id),
    );
    const hasPair = suggestions.some(
      (s) =>
        [String(acctA.id), String(acctB.id)].includes(s.accountAId) &&
        [String(acctA.id), String(acctB.id)].includes(s.accountBId),
    );
    assert.ok(!hasPair, "already-merged pair must not appear in suggestions");
  } finally {
    await orm.close();
  }
});

test("unmerge: native (no-provenance) group mints a fresh identity", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const conn = await makeConnection(em, testUser);

    const t0 = new Date("2024-01-01T00:00:00Z");
    const t1 = new Date("2024-01-02T00:00:00Z");
    const acctA = await makeAccountRow(em, testUser, conn, {
      providerAccountId: "native-a",
      createdAt: t0,
    });
    const acctB = await makeAccountRow(em, testUser, conn, {
      providerAccountId: "native-b",
      createdAt: t1,
    });

    const survivorId = await withDekContext(testUser.dek, async () => {
      const id = await mergeAccounts(em, testUser.user.id, [String(acctA.id), String(acctB.id)]);
      await em.flush();
      return id;
    });

    const [aPre, bPre] = await withDekContext(testUser.dek, () =>
      Promise.all([
        em.findOneOrFail(Account, { id: acctA.id }),
        em.findOneOrFail(Account, { id: acctB.id }),
      ]),
    );
    assert.equal(String(aPre.identity!.id), survivorId);
    assert.equal(String(bPre.identity!.id), survivorId);

    const caveat = await withDekContext(testUser.dek, async () => {
      const result = await unmergeAccount(em, testUser.user.id, String(acctB.id), SECRET);
      await em.flush();
      return result;
    });

    const [aPost, bPost] = await withDekContext(testUser.dek, () =>
      Promise.all([
        em.findOneOrFail(Account, { id: acctA.id }),
        em.findOneOrFail(Account, { id: acctB.id }),
      ]),
    );

    assert.equal(typeof caveat, "string");
    assert.notEqual(bPost.identity, null);
    assert.notEqual(String(bPost.identity!.id), survivorId);
    assert.equal(String(aPost.identity!.id), survivorId);

    const aCan = String(acctA.id) < String(acctB.id) ? String(acctA.id) : String(acctB.id);
    const bCan = String(acctA.id) < String(acctB.id) ? String(acctB.id) : String(acctA.id);
    const dnm = await em.findOne(AccountIdentityAssertion, {
      user: testUser.user.id,
      kind: "do_not_merge",
      accountA: aCan,
      accountB: bCan,
    } as never);
    assert.notEqual(dnm, null);
  } finally {
    await orm.close();
  }
});
