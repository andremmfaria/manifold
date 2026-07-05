import assert from "node:assert/strict";
import test from "node:test";

import { withDekContext } from "../../src/crypto/dek-context.js";
import { extractIdentifiers, resolveAccountIdentity } from "../../src/domain/account-identity.js";
import { backfillUser } from "../../src/domain/identity-backfill.js";
import { Account, AccountIdentifier, AccountIdentity } from "../../src/entities/accounts.js";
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

/**
 * Port of `backend/tests/unit/test_identity_backfill.py` (7 tests) -- Phase 4 acceptance tests for
 * `identity-backfill.ts`. Every test opens the DEK context itself around `backfillUser` (mirroring
 * Python's `with _dek_ctx(user): await _backfill_user(...)`), matching this port's explicit
 * architectural note that the module never opens its own context.
 */

async function countLiveIdentities(
  em: import("@mikro-orm/core").EntityManager,
  userId: string,
): Promise<number> {
  const rows = await em.find(AccountIdentity, { user: userId, mergedInto: null } as never);
  return rows.length;
}

async function countLiveIdentifiers(
  em: import("@mikro-orm/core").EntityManager,
  userId: string,
): Promise<number> {
  const rows = await em.find(AccountIdentifier, { user: userId, retiredAt: null } as never);
  return rows.length;
}

test("(a) idempotency: rerun produces zero new identities/identifiers", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const conn = await makeConnection(em, testUser);

    await makeAccountRow(em, testUser, conn, { iban: VALID_IBAN_A });
    await makeAccountRow(em, testUser, conn, { sortCode: SORT_CODE, accountNumber: ACCOUNT_NUM });

    await withDekContext(testUser.dek, async () => {
      const totals1 = { accountsProcessed: 0, accountsSkipped: 0 };
      await backfillUser(em, testUser.user.id, SECRET, totals1);
      await em.flush();
    });

    const identitiesAfter1 = await countLiveIdentities(em, testUser.user.id);
    const identifiersAfter1 = await countLiveIdentifiers(em, testUser.user.id);

    const totals2 = { accountsProcessed: 0, accountsSkipped: 0 };
    await withDekContext(testUser.dek, async () => {
      await backfillUser(em, testUser.user.id, SECRET, totals2);
      await em.flush();
    });

    const identitiesAfter2 = await countLiveIdentities(em, testUser.user.id);
    const identifiersAfter2 = await countLiveIdentifiers(em, testUser.user.id);

    assert.equal(identitiesAfter2, identitiesAfter1);
    assert.equal(identifiersAfter2, identifiersAfter1);
    assert.equal(totals2.accountsProcessed, 0);
  } finally {
    await orm.close();
  }
});

test("(b) order-independence: forward/reversed/shuffled processing produce the same partition", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const connA = await makeConnection(em, testUser);
    const connB = await makeConnection(em, testUser);
    const connC = await makeConnection(em, testUser);

    const t0 = new Date(Date.now() - 10 * 86400_000);

    const acct1 = await makeAccountRow(em, testUser, connA, { iban: VALID_IBAN_A, createdAt: t0 });
    const acct2 = await makeAccountRow(em, testUser, connB, {
      iban: VALID_IBAN_A,
      createdAt: new Date(t0.getTime() + 3600_000),
    });
    const acct3 = await makeAccountRow(em, testUser, connC, {
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
      createdAt: new Date(t0.getTime() + 7200_000),
    });
    const allAccounts = [acct1, acct2, acct3];

    function partitionOf(pairs: Array<{ id: string; identityId: string | null }>): Set<string> {
      const groups = new Map<string, string[]>();
      for (const p of pairs) {
        const key = p.identityId ?? `__null__${p.id}`;
        const arr = groups.get(key) ?? [];
        arr.push(p.id);
        groups.set(key, arr);
      }
      return new Set([...groups.values()].map((ids) => [...ids].sort().join(",")));
    }

    async function resetAndBackfill(order: Account[]): Promise<Set<string>> {
      await withDekContext(testUser.dek, async () => {
        for (const acct of allAccounts) {
          acct.identity = null;
        }
        const idents = await em.find(AccountIdentifier, { user: testUser.user.id } as never);
        for (const row of idents) em.remove(row);
        const identities = await em.find(AccountIdentity, { user: testUser.user.id } as never);
        for (const row of identities) em.remove(row);
        await em.flush();

        for (const acct of order) {
          const dto = {
            providerAccountId: String(acct.providerAccountId),
            accountType: acct.accountType,
            currency: acct.currency,
            iban: acct.iban ?? null,
            sortCode: acct.sortCode ?? null,
            accountNumber: acct.accountNumber ?? null,
          };
          const rows = extractIdentifiers(dto, testUser.user.id, "json", SECRET);
          await resolveAccountIdentity(em, acct, rows, testUser.user.id);
          await em.flush();
        }
      });

      const pairs = await withDekContext(testUser.dek, async () => {
        const results = [];
        for (const acct of allAccounts) {
          const fresh = await em.findOneOrFail(Account, { id: acct.id });
          results.push({
            id: String(acct.id),
            identityId: fresh.identity ? String(fresh.identity.id) : null,
          });
        }
        return results;
      });
      return partitionOf(pairs);
    }

    const partitionForward = await resetAndBackfill(allAccounts);
    const partitionReversed = await resetAndBackfill([...allAccounts].reverse());

    const shuffled = [acct2, acct3, acct1]; // fixed "shuffle" (deterministic, no RNG dependency)
    const partitionShuffled = await resetAndBackfill(shuffled);

    assert.deepEqual(partitionForward, partitionReversed);
    assert.deepEqual(partitionForward, partitionShuffled);

    const ids12 = [String(acct1.id), String(acct2.id)].sort().join(",");
    const ids3 = String(acct3.id);
    assert.ok(
      partitionForward.has(ids12),
      `expected ${ids12} in partition ${[...partitionForward]}`,
    );
    assert.ok(partitionForward.has(ids3), `expected ${ids3} in partition ${[...partitionForward]}`);
  } finally {
    await orm.close();
  }
});

test("(c) same IBAN across two connections collapses to 1 live identity", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const connA = await makeConnection(em, testUser);
    const connB = await makeConnection(em, testUser);

    await makeAccountRow(em, testUser, connA, { iban: VALID_IBAN_A });
    await makeAccountRow(em, testUser, connB, { iban: VALID_IBAN_A });

    await withDekContext(testUser.dek, async () => {
      const totals = { accountsProcessed: 0, accountsSkipped: 0 };
      await backfillUser(em, testUser.user.id, SECRET, totals);
      await em.flush();
    });

    const live = await countLiveIdentities(em, testUser.user.id);
    assert.equal(live, 1);
  } finally {
    await orm.close();
  }
});

test("(c) SCAN-only + IBAN-only + bridge collapse to exactly 1 identity", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const connScan = await makeConnection(em, testUser);
    const connIban = await makeConnection(em, testUser);
    const connBridge = await makeConnection(em, testUser);

    const t0 = new Date(Date.now() - 5 * 86400_000);

    await makeAccountRow(em, testUser, connScan, {
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
      createdAt: t0,
    });
    await makeAccountRow(em, testUser, connIban, {
      iban: VALID_IBAN_A,
      createdAt: new Date(t0.getTime() + 3600_000),
    });
    await makeAccountRow(em, testUser, connBridge, {
      iban: VALID_IBAN_A,
      sortCode: SORT_CODE,
      accountNumber: ACCOUNT_NUM,
      createdAt: new Date(t0.getTime() + 7200_000),
    });

    await withDekContext(testUser.dek, async () => {
      const totals = { accountsProcessed: 0, accountsSkipped: 0 };
      await backfillUser(em, testUser.user.id, SECRET, totals);
      await em.flush();
    });

    const live = await countLiveIdentities(em, testUser.user.id);
    assert.equal(live, 1, `expected 1 live identity after bridge, got ${live}`);

    const rows = await withDekContext(testUser.dek, () =>
      em.find(Account, { user: testUser.user.id } as never),
    );
    const identityIds = new Set(rows.map((r) => (r.identity ? String(r.identity.id) : null)));
    assert.ok(!identityIds.has(null), "some accounts still unassigned after backfill");
    assert.equal(identityIds.size, 1);
  } finally {
    await orm.close();
  }
});

test("(d) zero-identifier account: no crash, identity_id stays NULL", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const conn = await makeConnection(em, testUser);

    const acct = await makeAccountRow(em, testUser, conn, {
      iban: null,
      sortCode: null,
      accountNumber: null,
    });

    await withDekContext(testUser.dek, async () => {
      const totals = { accountsProcessed: 0, accountsSkipped: 0 };
      await backfillUser(em, testUser.user.id, SECRET, totals);
      await em.flush();
    });

    const fresh = await withDekContext(testUser.dek, () =>
      em.findOneOrFail(Account, { id: acct.id }),
    );
    assert.equal(fresh.identity ?? null, null);

    const live = await countLiveIdentities(em, testUser.user.id);
    assert.equal(live, 0);
  } finally {
    await orm.close();
  }
});

test("(d) zero-identifier account mixed with identifier accounts: no crash", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const connA = await makeConnection(em, testUser);
    const connB = await makeConnection(em, testUser);

    const acctZero = await makeAccountRow(em, testUser, connA, {
      iban: null,
      sortCode: null,
      accountNumber: null,
    });
    const acctIban = await makeAccountRow(em, testUser, connB, { iban: VALID_IBAN_A });

    await withDekContext(testUser.dek, async () => {
      const totals = { accountsProcessed: 0, accountsSkipped: 0 };
      await backfillUser(em, testUser.user.id, SECRET, totals);
      await em.flush();
    });

    const [zeroAfter, ibanAfter] = await withDekContext(testUser.dek, () =>
      Promise.all([
        em.findOneOrFail(Account, { id: acctZero.id }),
        em.findOneOrFail(Account, { id: acctIban.id }),
      ]),
    );
    assert.equal(zeroAfter.identity ?? null, null);
    assert.notEqual(ibanAfter.identity, null);

    const live = await countLiveIdentities(em, testUser.user.id);
    assert.equal(live, 1);
  } finally {
    await orm.close();
  }
});

test("full backfillUser exercise via two connections sharing an IBAN (public-surface integration)", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const testUser = await makeUser(em);
    const connA = await makeConnection(em, testUser);
    const connB = await makeConnection(em, testUser);

    await makeAccountRow(em, testUser, connA, { iban: VALID_IBAN_A });
    await makeAccountRow(em, testUser, connB, { iban: VALID_IBAN_A });

    const totals = { accountsProcessed: 0, accountsSkipped: 0 };
    await withDekContext(testUser.dek, async () => {
      await backfillUser(em, testUser.user.id, SECRET, totals);
      await em.flush();
    });

    assert.ok(totals.accountsProcessed >= 2);

    const live = await countLiveIdentities(em, testUser.user.id);
    assert.equal(live, 1, `expected 1 live identity after full backfill, got ${live}`);
  } finally {
    await orm.close();
  }
});
