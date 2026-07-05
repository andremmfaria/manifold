import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";

import { MikroORM } from "@mikro-orm/sqlite";

import { withUserDek } from "../../src/auth/dek.js";
import { createUser } from "../../src/domain/users.js";
import { ALL_ENTITIES } from "../../src/entities/index.js";
import { ProviderConnection } from "../../src/entities/accounts.js";
import { Account } from "../../src/entities/accounts.js";
import { Balance, Card } from "../../src/entities/cards.js";
import { DirectDebit, StandingOrder } from "../../src/entities/recurring.js";
import { Transaction } from "../../src/entities/transactions.js";
import { User } from "../../src/entities/users.js";
import { DefaultProvider } from "../../src/providers/base.js";
import { ProviderAuthError, SyncError } from "../../src/providers/exceptions.js";
import { registry } from "../../src/providers/registry.js";
import type {
  AccountData,
  BalanceData,
  CardData,
  DirectDebitData,
  PendingTransactionData,
  ProviderConnectionContext,
  StandingOrderData,
  TransactionData,
} from "../../src/providers/types.js";
import { performSync } from "../../src/jobs/sync-orchestration.js";
import { DefaultProviderAuth } from "../../src/providers/auth/base.js";

const SECRET_KEY = "test-secret-key-for-sync-orchestration-tests";

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [...ALL_ENTITIES],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

/** A fully controllable stub provider standing in for TrueLayer/JSON -- returns fixed fixture
 *  data (or throws a scripted error), so the orchestration's upsert/dedup/lifecycle logic can be
 *  exercised deterministically without any real network dependency. */
class StubSyncProvider extends DefaultProvider {
  readonly providerType = "stub-sync";
  readonly displayName = "Stub Sync";
  override readonly supportsPending = true;
  override readonly supportsDirectDebits = true;
  override readonly supportsCards = true;
  override readonly supportsStandingOrders = true;
  auth = new (class extends DefaultProviderAuth {})();

  throwOnFetch: Error | null = null;
  transactionAmounts: string[] = ["10.00", "-5.00"];

  async getAccounts(_context: ProviderConnectionContext): Promise<AccountData[]> {
    if (this.throwOnFetch) throw this.throwOnFetch;
    return [
      {
        providerAccountId: "acc-1",
        accountType: "current",
        currency: "GBP",
        displayName: "Everyday",
        rawPayload: {},
      },
    ];
  }

  async getBalances(
    _context: ProviderConnectionContext,
    accounts: AccountData[],
  ): Promise<BalanceData[]> {
    return accounts.map((a) => ({
      accountId: a.providerAccountId,
      available: "100.00",
      current: "100.00",
      currency: "GBP",
      rawPayload: {},
    }));
  }

  async getTransactions(
    _context: ProviderConnectionContext,
    account: AccountData,
  ): Promise<TransactionData[]> {
    return this.transactionAmounts.map((amount, i) => ({
      providerTransactionId: `txn-${account.providerAccountId}-${i}`,
      amount,
      currency: "GBP",
      transactionType: amount.startsWith("-") ? "debit" : "credit",
      transactionDate: "2026-01-01T00:00:00Z",
      rawPayload: {},
    }));
  }

  override async getPendingTransactions(): Promise<PendingTransactionData[]> {
    return [
      {
        providerTransactionId: "pending-1",
        amount: "1.00",
        currency: "GBP",
        rawPayload: {},
      },
    ];
  }

  override async getCards(): Promise<CardData[]> {
    return [
      {
        providerCardId: "card-1",
        accountProviderId: "acc-1",
        currency: "GBP",
        rawPayload: {},
      },
    ];
  }

  override async getDirectDebits(): Promise<DirectDebitData[]> {
    return [{ providerMandateId: "dd-1", name: "Gym", rawPayload: {} }];
  }

  override async getStandingOrders(): Promise<StandingOrderData[]> {
    return [{ providerStandingOrderId: "so-1", rawPayload: {} }];
  }
}

async function seedConnection(orm: Awaited<ReturnType<typeof makeOrm>>) {
  const em = orm.em.fork();
  const user = await createUser(
    em,
    { username: "alice", password: "pw123456", role: "regular" },
    SECRET_KEY,
  );
  const connectionId = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
    const connection = ownerEm.create(ProviderConnection, {
      user: ownerEm.getReference(User, user.id),
      providerType: "stub-sync",
      status: "inactive",
      authStatus: "connected",
      credentialsEncrypted: { access_token: "tok" },
      config: {},
    });
    await ownerEm.flush();
    return connection.id;
  });
  return { em, user, connectionId };
}

test("performSync: fetches from the provider and upserts accounts/balances/cards/transactions/pending/DD/SO, marking the run success", async () => {
  const orm = await makeOrm();
  try {
    const stub = new StubSyncProvider();
    registry.register("stub-sync", () => stub);
    const { em, user, connectionId } = await seedConnection(orm);

    const run = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const connection = await ownerEm.findOne(ProviderConnection, { id: connectionId });
      return performSync({ em: ownerEm, connection: connection!, secretKey: SECRET_KEY });
    });

    assert.equal(run.status, "success");
    assert.equal(run.accountsSynced, 1);
    assert.equal(run.transactionsSynced, 2);
    assert.equal(run.newTransactions, 2);

    const counts = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => ({
      accounts: await ownerEm.count(Account, {}),
      balances: await ownerEm.count(Balance, {}),
      cards: await ownerEm.count(Card, {}),
      transactions: await ownerEm.count(Transaction, {}),
      directDebits: await ownerEm.count(DirectDebit, {}),
      standingOrders: await ownerEm.count(StandingOrder, {}),
    }));
    assert.equal(counts.accounts, 1);
    assert.equal(counts.balances, 1);
    assert.equal(counts.cards, 1);
    assert.equal(counts.transactions, 2);
    assert.equal(counts.directDebits, 1);
    assert.equal(counts.standingOrders, 1);

    const connection = await withUserDek(em, user.id, SECRET_KEY, (ownerEm) =>
      ownerEm.findOne(ProviderConnection, { id: connectionId }),
    );
    assert.equal(connection?.status, "active");
    assert.equal(connection?.authStatus, "connected");
    assert.ok(connection?.lastSyncAt);
  } finally {
    await orm.close();
  }
});

test("performSync: re-running against the same fixture data dedups transactions (newTransactions=0 on the second run)", async () => {
  const orm = await makeOrm();
  try {
    const stub = new StubSyncProvider();
    registry.register("stub-sync-dedup", () => stub);
    stub.providerType; // keep TS from complaining about unused readonly override pattern above
    const em0 = orm.em.fork();
    const user = await createUser(
      em0,
      { username: "bob", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );
    const connectionId = await withUserDek(em0, user.id, SECRET_KEY, async (ownerEm) => {
      const connection = ownerEm.create(ProviderConnection, {
        user: ownerEm.getReference(User, user.id),
        providerType: "stub-sync-dedup",
        status: "inactive",
        authStatus: "connected",
        credentialsEncrypted: { access_token: "tok" },
        config: {},
      });
      await ownerEm.flush();
      return connection.id;
    });

    async function runOnce() {
      return withUserDek(em0, user.id, SECRET_KEY, async (ownerEm) => {
        const connection = await ownerEm.findOne(ProviderConnection, { id: connectionId });
        return performSync({ em: ownerEm, connection: connection!, secretKey: SECRET_KEY });
      });
    }

    const first = await runOnce();
    assert.equal(first.newTransactions, 2);
    const second = await runOnce();
    assert.equal(
      second.newTransactions,
      0,
      "identical provider_transaction_ids must not re-insert",
    );
    assert.equal(
      second.transactionsSynced,
      2,
      "transactionsSynced still counts every fetched item",
    );

    const txnCount = await withUserDek(em0, user.id, SECRET_KEY, (ownerEm) =>
      ownerEm.count(Transaction, {}),
    );
    assert.equal(txnCount, 2, "no duplicate rows created across two syncs");
  } finally {
    await orm.close();
  }
});

test("performSync: a SyncError marks the run failed and sets connection.status=error", async () => {
  const orm = await makeOrm();
  try {
    const stub = new StubSyncProvider();
    stub.throwOnFetch = new SyncError("boom", { errorCode: "validation_error" });
    registry.register("stub-sync-error", () => stub);
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "carol", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );
    const connectionId = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const connection = ownerEm.create(ProviderConnection, {
        user: ownerEm.getReference(User, user.id),
        providerType: "stub-sync-error",
        status: "inactive",
        authStatus: "connected",
        credentialsEncrypted: {},
        config: {},
      });
      await ownerEm.flush();
      return connection.id;
    });

    const run = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const connection = await ownerEm.findOne(ProviderConnection, { id: connectionId });
      return performSync({ em: ownerEm, connection: connection!, secretKey: SECRET_KEY });
    });

    assert.equal(run.status, "failed");
    assert.equal(run.errorCode, "validation_error");
    const connection = await withUserDek(em, user.id, SECRET_KEY, (ownerEm) =>
      ownerEm.findOne(ProviderConnection, { id: connectionId }),
    );
    assert.equal(connection?.status, "error");
  } finally {
    await orm.close();
  }
});

test("performSync: a ProviderAuthError marks the run failed and flips the connection to refresh_failed", async () => {
  const orm = await makeOrm();
  try {
    const stub = new StubSyncProvider();
    stub.throwOnFetch = new ProviderAuthError();
    registry.register("stub-sync-autherror", () => stub);
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "dave", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );
    const connectionId = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const connection = ownerEm.create(ProviderConnection, {
        user: ownerEm.getReference(User, user.id),
        providerType: "stub-sync-autherror",
        status: "inactive",
        authStatus: "connected",
        credentialsEncrypted: {},
        config: {},
      });
      await ownerEm.flush();
      return connection.id;
    });

    const run = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const connection = await ownerEm.findOne(ProviderConnection, { id: connectionId });
      return performSync({ em: ownerEm, connection: connection!, secretKey: SECRET_KEY });
    });

    assert.equal(run.status, "failed");
    assert.equal(run.errorCode, "provider_auth");
    const connection = await withUserDek(em, user.id, SECRET_KEY, (ownerEm) =>
      ownerEm.findOne(ProviderConnection, { id: connectionId }),
    );
    assert.equal(connection?.authStatus, "refresh_failed");
    assert.equal(connection?.status, "error");
  } finally {
    await orm.close();
  }
});
