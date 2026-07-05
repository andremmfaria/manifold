import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";
import { MikroORM } from "@mikro-orm/sqlite";
import type { EntityManager } from "@mikro-orm/core";

import { withDekContext } from "../../src/crypto/dek-context.js";
import { legacyDedupHash } from "../../src/db/dedup.js";
import { computeTier1Hash } from "../../src/domain/transaction-fingerprint.js";
import {
  InvalidSyncRunTransitionError,
  createQueuedSyncRun,
  markSyncRunFailed,
  markSyncRunRunning,
  markSyncRunSuccess,
  syncPendingTransactions,
  syncTransactions,
  type SyncTransactionItem,
} from "../../src/domain/sync-engine.js";
import { Account, AccountIdentity, ProviderConnection } from "../../src/entities/accounts.js";
import { Event } from "../../src/entities/events.js";
import { PendingTransaction, Transaction } from "../../src/entities/transactions.js";
import { SyncRun } from "../../src/entities/sync.js";
import { User } from "../../src/entities/users.js";

/**
 * Integration port of `backend/tests/integration/test_txn_dedup.py` (TC1-TC8, real SQLite,
 * exercised via `syncTransactions` -- the Node port of `_sync_transactions`) plus this task's
 * two remaining named golden cases (db-operation-inventory.md):
 *
 *   - Golden 5 = TC8 below (post-merge stale collapse, ported directly from Python).
 *   - Golden 6 (tier1 identity mismatch skip) has no direct Python unit-test analogue -- it is
 *     a defensive branch for a rare mid-flight unmerge/re-split race, so it's constructed here
 *     by hand: seed a row whose `identityDedupHash` matches the incoming hash, then mutate that
 *     row's owning account to a DIFFERENT identity before re-syncing, to force the mismatch path.
 *   - Golden 12 (pending delete+reinsert) exercises `syncPendingTransactions` directly.
 *
 * Golden cases 1-4 (account upsert / legacy hash format / tier1 basic collapse) are already
 * covered by Phase C's `test/schema/upsert-golden.test.ts` -- not duplicated here.
 */

const SECRET_KEY = "test-secret-key-for-unit-tests-only-32chars";

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [
      User,
      ProviderConnection,
      Account,
      AccountIdentity,
      Transaction,
      PendingTransaction,
      SyncRun,
      Event,
    ],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

function makeTxnItem(
  providerTransactionId: string,
  overrides: Partial<SyncTransactionItem> = {},
): SyncTransactionItem {
  return {
    providerTransactionId,
    amount: "4.50",
    currency: "GBP",
    transactionType: "debit",
    transactionCategory: null,
    description: "STARBUCKS LONDON",
    merchantName: null,
    merchantCategory: null,
    transactionDate: "2024-01-15",
    settledDate: null,
    runningBalance: null,
    rawPayload: {},
    ...overrides,
  };
}

async function seedUser(em: EntityManager): Promise<User> {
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
  return user;
}

async function makeConnection(
  em: EntityManager,
  user: User,
  dek: Buffer,
): Promise<ProviderConnection> {
  const now = new Date();
  return withDekContext(dek, async () => {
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
}

async function makeIdentity(em: EntityManager, user: User, dek: Buffer): Promise<AccountIdentity> {
  const now = new Date();
  return withDekContext(dek, async () => {
    const identity = em.create(AccountIdentity, {
      user,
      origin: "auto",
      createdAt: now,
      updatedAt: now,
    });
    await em.flush();
    return identity;
  });
}

async function makeAccount(
  em: EntityManager,
  user: User,
  connection: ProviderConnection,
  dek: Buffer,
  identity?: AccountIdentity | null,
): Promise<Account> {
  const now = new Date();
  return withDekContext(dek, async () => {
    const account = em.create(Account, {
      user,
      providerConnection: connection,
      providerAccountId: `prov-acct-${crypto.randomUUID().slice(0, 8)}`,
      accountType: "personal",
      currency: "GBP",
      displayName: "Test Account",
      isActive: true,
      identity: identity ?? null,
      createdAt: now,
      updatedAt: now,
    } as never);
    await em.flush();
    return account;
  });
}

// ── TC1: Same txn via two connections under same identity -> ONE row ────────

test("TC1: same txn two connections one identity produces one row", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x01);
    const em = orm.em.fork();
    const user = await seedUser(em);
    const connA = await makeConnection(em, user, dek);
    const connB = await makeConnection(em, user, dek);
    const identity = await makeIdentity(em, user, dek);
    const accountA = await makeAccount(em, user, connA, dek, identity);
    const accountB = await makeAccount(em, user, connB, dek, identity);

    const txnId = "TXN-SHARED-001";
    const txn = makeTxnItem(txnId);

    const insertedA = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: connA.id,
        account: accountA,
        transactions: [txn],
        secretKey: SECRET_KEY,
      }),
    );
    assert.equal(insertedA, 1);

    const insertedB = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: connB.id,
        account: accountB,
        transactions: [txn],
        secretKey: SECRET_KEY,
      }),
    );
    assert.equal(insertedB, 0, "Tier 1 dedup: second connection must not produce a new row");

    const expectedHash = computeTier1Hash(identity.id, txnId, SECRET_KEY);
    const rows = await withDekContext(dek, () =>
      orm.em.fork().find(Transaction, { identityDedupHash: expectedHash! }),
    );
    assert.equal(rows.length, 1);
  } finally {
    await orm.close();
  }
});

// ── TC2: Two genuinely-distinct transactions -> TWO rows ────────────────────

test("TC2: distinct transactions same amount/date not collapsed", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x02);
    const em = orm.em.fork();
    const user = await seedUser(em);
    const conn = await makeConnection(em, user, dek);
    const identity = await makeIdentity(em, user, dek);
    const account = await makeAccount(em, user, conn, dek, identity);

    const txnA = makeTxnItem("TXN-A", { amount: "9.99", description: "NETFLIX MONTHLY" });
    const txnB = makeTxnItem("TXN-B", { amount: "9.99", description: "SPOTIFY MONTHLY" });

    const inserted = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: conn.id,
        account,
        transactions: [txnA, txnB],
        secretKey: SECRET_KEY,
      }),
    );
    assert.equal(inserted, 2);

    const rows = await withDekContext(dek, () =>
      orm.em.fork().find(Transaction, { account: account.id }),
    );
    assert.equal(rows.length, 2);
  } finally {
    await orm.close();
  }
});

// ── TC3: Single-connection account (no identity) -> legacy dedup path ───────

test("TC3: no identity uses legacy dedup, re-sync is idempotent", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x03);
    const em = orm.em.fork();
    const user = await seedUser(em);
    const conn = await makeConnection(em, user, dek);
    const account = await makeAccount(em, user, conn, dek, null);
    assert.equal(account.identity, null);

    const txn = makeTxnItem("TXN-LEGACY-001");

    const inserted1 = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: conn.id,
        account,
        transactions: [txn],
        secretKey: SECRET_KEY,
      }),
    );
    assert.equal(inserted1, 1);

    const inserted2 = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: conn.id,
        account,
        transactions: [txn],
        secretKey: SECRET_KEY,
      }),
    );
    assert.equal(inserted2, 0);

    const rows = await withDekContext(dek, () =>
      orm.em.fork().find(Transaction, { account: account.id }),
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].identityDedupHash, null);
    assert.notEqual(rows[0].dedupHash, null);
    assert.equal(rows[0].dedupHash.length, 32);
  } finally {
    await orm.close();
  }
});

// ── TC4: Tier 2 disabled by default -> different provider ids, same content -> 2 rows ─

test("TC4: tier2 disabled, different txn ids same content inserts two rows", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x04);
    const em = orm.em.fork();
    const user = await seedUser(em);
    const connA = await makeConnection(em, user, dek);
    const connB = await makeConnection(em, user, dek);
    const identity = await makeIdentity(em, user, dek);
    const accountA = await makeAccount(em, user, connA, dek, identity);
    const accountB = await makeAccount(em, user, connB, dek, identity);

    const txnA = makeTxnItem("TXN-CONN-A-001", { amount: "4.50", description: "STARBUCKS LONDON" });
    const txnB = makeTxnItem("TXN-CONN-B-999", { amount: "4.50", description: "STARBUCKS LONDON" });

    const insertedA = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: connA.id,
        account: accountA,
        transactions: [txnA],
        secretKey: SECRET_KEY,
      }),
    );
    assert.equal(insertedA, 1);

    const insertedB = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: connB.id,
        account: accountB,
        transactions: [txnB],
        secretKey: SECRET_KEY,
      }),
    );
    assert.equal(insertedB, 1, "Tier 2 must be DISABLED by default");

    const rowsA = await withDekContext(dek, () =>
      orm.em.fork().find(Transaction, { account: accountA.id }),
    );
    const rowsB = await withDekContext(dek, () =>
      orm.em.fork().find(Transaction, { account: accountB.id }),
    );
    assert.equal(rowsA.length, 1);
    assert.equal(rowsB.length, 1);
    assert.notEqual(rowsA[0].contentHash, null);
    assert.equal(rowsA[0].contentHash, rowsB[0].contentHash, "same content -> same content_hash");
  } finally {
    await orm.close();
  }
});

// ── TC5: Different identities, same content -> NOT collapsed ────────────────

test("TC5: different identities same content not collapsed", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x05);
    const em = orm.em.fork();
    const user = await seedUser(em);
    const connA = await makeConnection(em, user, dek);
    const connB = await makeConnection(em, user, dek);
    const identityA = await makeIdentity(em, user, dek);
    const identityB = await makeIdentity(em, user, dek);
    const accountA = await makeAccount(em, user, connA, dek, identityA);
    const accountB = await makeAccount(em, user, connB, dek, identityB);

    const txn = makeTxnItem("TXN-SAME-001");

    const insertedA = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: connA.id,
        account: accountA,
        transactions: [txn],
        secretKey: SECRET_KEY,
      }),
    );
    const insertedB = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: connB.id,
        account: accountB,
        transactions: [txn],
        secretKey: SECRET_KEY,
      }),
    );

    assert.equal(insertedA, 1);
    assert.equal(insertedB, 1, "different identities must never be collapsed");

    const rowA = await withDekContext(dek, () =>
      orm.em.fork().findOneOrFail(Transaction, { account: accountA.id }),
    );
    const rowB = await withDekContext(dek, () =>
      orm.em.fork().findOneOrFail(Transaction, { account: accountB.id }),
    );
    assert.notEqual(rowA.identityDedupHash, rowB.identityDedupHash);
  } finally {
    await orm.close();
  }
});

// ── TC6: new dedup columns present and nullable/defaulted correctly ─────────

test("TC6: new columns present and nullable/defaulted by default (no identity)", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x66);
    const em = orm.em.fork();
    const user = await seedUser(em);
    const conn = await makeConnection(em, user, dek);
    const account = await makeAccount(em, user, conn, dek, null);

    await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: conn.id,
        account,
        transactions: [makeTxnItem("TXN-COLS-001")],
        secretKey: SECRET_KEY,
      }),
    );

    const row = await withDekContext(dek, () =>
      orm.em.fork().findOneOrFail(Transaction, { account: account.id }),
    );
    // No identity -> legacy path -> identityDedupHash and contentHash stay null.
    assert.equal(row.identityDedupHash, null);
    assert.equal(row.contentHash, null);
    assert.equal(row.isCrossConnectionDuplicate, false);
  } finally {
    await orm.close();
  }
});

// ── TC7: Re-sync after identity assigned -> backfills hash, no duplicate ────

test("TC7: resync after identity assigned backfills hash without duplicate", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x07);
    const em = orm.em.fork();
    const user = await seedUser(em);
    const conn = await makeConnection(em, user, dek);
    const account = await makeAccount(em, user, conn, dek, null);
    assert.equal(account.identity, null);

    const txn = makeTxnItem("TXN-BACKFILL-0001");
    const inserted1 = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: conn.id,
        account,
        transactions: [txn],
        secretKey: SECRET_KEY,
      }),
    );
    assert.equal(inserted1, 1);

    const legacyRow = await withDekContext(dek, () =>
      orm.em.fork().findOneOrFail(Transaction, { account: account.id }),
    );
    assert.equal(legacyRow.identityDedupHash, null);

    const identity = await makeIdentity(em, user, dek);
    await withDekContext(dek, async () => {
      account.identity = identity;
      await em.flush();
    });

    const inserted2 = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: conn.id,
        account,
        transactions: [txn],
        secretKey: SECRET_KEY,
      }),
    );
    assert.equal(inserted2, 0, "re-sync of existing row must not count as a new insert");

    const rows = await withDekContext(dek, () =>
      orm.em.fork().find(Transaction, { account: account.id }),
    );
    assert.equal(rows.length, 1);
    const expectedHash = computeTier1Hash(identity.id, "TXN-BACKFILL-0001", SECRET_KEY);
    assert.equal(rows[0].identityDedupHash, expectedHash);
  } finally {
    await orm.close();
  }
});

// ── TC8 / Golden 5: post-merge re-sync collapses pre-existing duplicate ─────

test("TC8 / golden case 5: post-merge resync collapses stale duplicate without crash (tier1_collapse_stale_duplicate)", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x08);
    const em = orm.em.fork();
    const user = await seedUser(em);
    const connA = await makeConnection(em, user, dek);
    const connB = await makeConnection(em, user, dek);
    const identityX = await makeIdentity(em, user, dek);
    const identityY = await makeIdentity(em, user, dek);
    const accountA = await makeAccount(em, user, connA, dek, identityX);
    const accountB = await makeAccount(em, user, connB, dek, identityY);

    const sharedTxnId = "TXN-POSTMERGE-CRASH-001";
    const legacyHashA = legacyDedupHash(connA.id, sharedTxnId);
    const legacyHashB = legacyDedupHash(connB.id, sharedTxnId);
    const tier1HashX = computeTier1Hash(identityX.id, sharedTxnId, SECRET_KEY)!;
    const tier1HashY = computeTier1Hash(identityY.id, sharedTxnId, SECRET_KEY)!;

    let row1Id = "";
    let row2Id = "";
    await withDekContext(dek, async () => {
      const row1 = em.create(Transaction, {
        account: accountA,
        providerTransactionId: sharedTxnId,
        status: "booked",
        amount: "25.00",
        currency: "GBP",
        transactionType: "debit",
        description: "DUPLICATE MERCHANT",
        transactionDate: "2024-03-01",
        dedupHash: legacyHashA,
        identityDedupHash: tier1HashX,
      } as never);
      const row2 = em.create(Transaction, {
        account: accountB,
        providerTransactionId: sharedTxnId,
        status: "booked",
        amount: "25.00",
        currency: "GBP",
        transactionType: "debit",
        description: "DUPLICATE MERCHANT",
        transactionDate: "2024-03-01",
        dedupHash: legacyHashB,
        identityDedupHash: tier1HashY,
      } as never);
      await em.flush();
      row1Id = row1.id;
      row2Id = row2.id;

      // Simulate merge: Y -> X (re-point acctB to identity X).
      accountB.identity = identityX;
      await em.flush();
    });

    const txnItem = makeTxnItem(sharedTxnId, {
      amount: "25.00",
      description: "DUPLICATE MERCHANT",
    });
    const inserted = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: connB.id,
        account: accountB,
        transactions: [txnItem],
        secretKey: SECRET_KEY,
      }),
    );
    assert.equal(inserted, 0, "post-merge re-sync must not count as a new insert");

    const survivors = await withDekContext(dek, () =>
      orm.em.fork().find(Transaction, { identityDedupHash: tier1HashX }),
    );
    assert.equal(survivors.length, 1, "exactly one row after post-merge collapse");
    assert.equal(survivors[0].id, row1Id, "survivor must be the original row1 (connA)");

    const staleCheck = await withDekContext(dek, () =>
      orm.em.fork().findOne(Transaction, { id: row2Id }),
    );
    assert.equal(staleCheck, null, "stale row2 must be deleted (collapsed)");

    // Idempotency: second re-sync is a no-op.
    const inserted2 = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: connB.id,
        account: accountB,
        transactions: [txnItem],
        secretKey: SECRET_KEY,
      }),
    );
    assert.equal(inserted2, 0);
    const survivors2 = await withDekContext(dek, () =>
      orm.em.fork().find(Transaction, { identityDedupHash: tier1HashX }),
    );
    assert.equal(survivors2.length, 1);
  } finally {
    await orm.close();
  }
});

// ── Golden case 6: tier1 identity mismatch -> skip, not inserted ────────────

test("golden case 6: tier1 identity mismatch is skipped, not inserted (tier1_identity_mismatch_skipped)", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x06);
    const em = orm.em.fork();
    const user = await seedUser(em);
    const connA = await makeConnection(em, user, dek);
    const connB = await makeConnection(em, user, dek);
    const identityX = await makeIdentity(em, user, dek);
    const identityZ = await makeIdentity(em, user, dek);
    const accountA = await makeAccount(em, user, connA, dek, identityX);
    const accountB = await makeAccount(em, user, connB, dek, identityX);

    const sharedTxnId = "TXN-MISMATCH-001";
    const txn = makeTxnItem(sharedTxnId);

    // Seed the row via connA under identity X (normal Tier1 path).
    const insertedA = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: connA.id,
        account: accountA,
        transactions: [txn],
        secretKey: SECRET_KEY,
      }),
    );
    assert.equal(insertedA, 1);

    // Simulate a mid-flight unmerge/re-split race: accountA (the row's owner) is re-pointed to a
    // DIFFERENT identity (Z) WITHOUT the transaction being re-synced -- so the stored row's
    // identity_dedup_hash still reflects X, but its owning account now reports identity Z.
    await withDekContext(dek, async () => {
      accountA.identity = identityZ;
      await em.flush();
    });

    // accountB still resolves identity_id=X, so it computes the SAME tier1Hash(X, txn) and finds
    // the existing row via identityDedupHash -- but that row's CURRENT account (accountA) belongs
    // to identity Z, not X: a mismatch. Must be skipped, not inserted, no mutation.
    const insertedB = await withDekContext(dek, () =>
      syncTransactions({
        em,
        connectionId: connB.id,
        account: accountB,
        transactions: [txn],
        secretKey: SECRET_KEY,
      }),
    );
    assert.equal(insertedB, 0, "mismatch must not count as a new insert");

    const tier1HashX = computeTier1Hash(identityX.id, sharedTxnId, SECRET_KEY)!;
    const rows = await withDekContext(dek, () =>
      orm.em.fork().find(Transaction, { identityDedupHash: tier1HashX }),
    );
    assert.equal(rows.length, 1, "no new row created for the mismatched sync attempt");
    assert.equal(
      rows[0].account?.id,
      accountA.id,
      "existing row untouched -- still owned by accountA",
    );
  } finally {
    await orm.close();
  }
});

// ── Golden case 12: pending transactions delete+reinsert wholesale ─────────

test("golden case 12: pending transactions are wholesale replaced on every sync", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x0c);
    const em = orm.em.fork();
    const user = await seedUser(em);
    const conn = await makeConnection(em, user, dek);
    const account = await makeAccount(em, user, conn, dek, null);

    await withDekContext(dek, () =>
      syncPendingTransactions(em, account, [
        {
          providerTransactionId: "pend-1",
          amount: "1.00",
          currency: "GBP",
          description: "OLD-1",
          merchantName: null,
          transactionDate: "2024-01-01",
          rawPayload: {},
        },
        {
          providerTransactionId: "pend-2",
          amount: "2.00",
          currency: "GBP",
          description: "OLD-2",
          merchantName: null,
          transactionDate: "2024-01-01",
          rawPayload: {},
        },
      ]),
    );

    const afterFirst = await withDekContext(dek, () =>
      orm.em.fork().find(PendingTransaction, { account: account.id }),
    );
    assert.equal(afterFirst.length, 2);
    const oldIds = new Set(afterFirst.map((r) => r.id));

    await withDekContext(dek, () =>
      syncPendingTransactions(em, account, [
        {
          providerTransactionId: "pend-3",
          amount: "3.00",
          currency: "GBP",
          description: "NEW-1",
          merchantName: null,
          transactionDate: "2024-02-01",
          rawPayload: {},
        },
      ]),
    );

    const afterSecond = await withDekContext(dek, () =>
      orm.em.fork().find(PendingTransaction, { account: account.id }),
    );
    assert.equal(afterSecond.length, 1, "all old pending rows replaced, not accumulated");
    assert.ok(!oldIds.has(afterSecond[0].id), "surviving row is a fresh insert, not a stale row");
    assert.equal(afterSecond[0].providerTransactionId, "pend-3");
  } finally {
    await orm.close();
  }
});

// ── SyncRun lifecycle: queued -> running -> success|failed only ────────────

test("SyncRun lifecycle: queued -> running -> success", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x09);
    const em = orm.em.fork();
    const user = await seedUser(em);
    const conn = await makeConnection(em, user, dek);

    const run = createQueuedSyncRun(em, conn);
    assert.equal(run.status, "queued");
    // The still-managed `conn` (encrypted `providerType`) needs an active DEK context on every
    // flush from this `em`, per the F6 finding in test/schema/dek-context.test.ts -- AES-GCM's
    // fresh nonce per encrypt makes every encrypted column look "dirty" on re-diff otherwise.
    await withDekContext(dek, () => em.flush());

    markSyncRunRunning(run);
    assert.equal(run.status, "running");
    assert.notEqual(run.startedAt, null);

    markSyncRunSuccess(run, { accountsSynced: 2, transactionsSynced: 5, newTransactions: 3 });
    assert.equal(run.status, "success");
    assert.equal(run.accountsSynced, 2);
    assert.equal(run.transactionsSynced, 5);
    assert.equal(run.newTransactions, 3);
    assert.notEqual(run.completedAt, null);
  } finally {
    await orm.close();
  }
});

test("SyncRun lifecycle: queued -> running -> failed", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x0a);
    const em = orm.em.fork();
    const user = await seedUser(em);
    const conn = await makeConnection(em, user, dek);

    const run = createQueuedSyncRun(em, conn);
    await withDekContext(dek, () => em.flush());
    markSyncRunRunning(run);
    markSyncRunFailed(run, { errorCode: "provider_error", errorDetail: { message: "boom" } });

    assert.equal(run.status, "failed");
    assert.equal(run.errorCode, "provider_error");
    assert.deepEqual(run.errorDetail, { message: "boom" });
  } finally {
    await orm.close();
  }
});

test("SyncRun lifecycle: illegal transitions throw (no queued->success, no running->running, no terminal re-entry)", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x0b);
    const em = orm.em.fork();
    const user = await seedUser(em);
    const conn = await makeConnection(em, user, dek);

    const run = createQueuedSyncRun(em, conn);
    await withDekContext(dek, () => em.flush());

    assert.throws(
      () =>
        markSyncRunSuccess(run, { accountsSynced: 0, transactionsSynced: 0, newTransactions: 0 }),
      InvalidSyncRunTransitionError,
      "queued -> success must be illegal (must pass through running)",
    );

    markSyncRunRunning(run);
    assert.throws(
      () => markSyncRunRunning(run),
      InvalidSyncRunTransitionError,
      "running -> running must be illegal",
    );

    markSyncRunSuccess(run, { accountsSynced: 1, transactionsSynced: 1, newTransactions: 1 });
    assert.throws(
      () => markSyncRunFailed(run, { errorCode: "x" }),
      InvalidSyncRunTransitionError,
      "success is terminal -- no re-entry",
    );
  } finally {
    await orm.close();
  }
});
