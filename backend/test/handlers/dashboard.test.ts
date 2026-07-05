import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";

import { withUserDek } from "../../src/auth/dek.js";
import { Account, ProviderConnection } from "../../src/entities/accounts.js";
import { Balance } from "../../src/entities/cards.js";
import { Transaction } from "../../src/entities/transactions.js";
import { User } from "../../src/entities/users.js";
import { makeOrm, makeUser, buildApp, request, SECRET_KEY } from "./test-helpers.js";

async function login(app: Express, username: string, password: string) {
  const res = await request(app, {
    method: "POST",
    path: "/api/v1/auth/login",
    body: { username, password },
  });
  assert.equal(res.status, 200);
  return res.cookies;
}

/**
 * Golden test case 25: dashboard scoped aggregates, including the R-c extension fields
 * (`total_balance` per-currency map when the caller's accounts span multiple currencies,
 * `activity_24h` counting only transactions created in the trailing 24h).
 */
test("getDashboardSummary: R-c total_balance is a per-currency map when accounts span multiple currencies, and activity_24h only counts the trailing 24h", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { username: "dashuser1", password: "dashuser1-password-1" });
    const em = orm.em.fork();
    await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const connection = ownerEm.create(ProviderConnection, {
        user: ownerEm.getReference(User, user.id),
        providerType: "json",
        status: "active",
        authStatus: "connected",
      } as never);
      await ownerEm.flush();

      const gbpAccount = ownerEm.create(Account, {
        user: ownerEm.getReference(User, user.id),
        providerConnection: connection,
        providerAccountId: "acct-gbp",
        accountType: "TRANSACTION",
        currency: "GBP",
      } as never);
      const usdAccount = ownerEm.create(Account, {
        user: ownerEm.getReference(User, user.id),
        providerConnection: connection,
        providerAccountId: "acct-usd",
        accountType: "TRANSACTION",
        currency: "USD",
      } as never);
      await ownerEm.flush();

      ownerEm.create(Balance, {
        account: gbpAccount,
        current: "100.50",
        recordedAt: new Date("2024-01-01T00:00:00Z"),
      } as never);
      ownerEm.create(Balance, {
        account: gbpAccount,
        current: "150.25",
        recordedAt: new Date("2024-02-01T00:00:00Z"),
      } as never);
      ownerEm.create(Balance, {
        account: usdAccount,
        current: "42.00",
        recordedAt: new Date("2024-01-15T00:00:00Z"),
      } as never);
      await ownerEm.flush();

      const now = new Date();
      const within24h = new Date(now.getTime() - 60 * 60 * 1000);
      const outside24h = new Date(now.getTime() - 30 * 60 * 60 * 1000);

      const recentTxn = ownerEm.create(Transaction, {
        account: gbpAccount,
        providerTransactionId: "txn-recent",
        status: "booked",
        dedupHash: "dedup-recent",
      } as never);
      const oldTxn = ownerEm.create(Transaction, {
        account: gbpAccount,
        providerTransactionId: "txn-old",
        status: "booked",
        dedupHash: "dedup-old",
      } as never);
      await ownerEm.flush();
      recentTxn.createdAt = within24h;
      oldTxn.createdAt = outside24h;
      await ownerEm.flush();
    });

    const app = buildApp(orm);
    const cookies = await login(app, "dashuser1", "dashuser1-password-1");
    const res = await request(app, { method: "GET", path: "/api/v1/dashboard/summary", cookies });
    assert.equal(res.status, 200);
    const body = res.body as {
      accounts_total: number;
      total_balance: string | Record<string, string>;
      activity_24h: number;
    };
    assert.equal(body.accounts_total, 2);
    // Latest balance only (150.25 for GBP, not the earlier 100.50) -- per-currency, since two
    // currencies are present in scope.
    assert.deepEqual(body.total_balance, { GBP: "150.25", USD: "42" });
    assert.equal(body.activity_24h, 1);
  } finally {
    await orm.close();
  }
});

test("getDashboardSummary: total_balance is a literal sum when every account shares one currency", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { username: "dashuser2", password: "dashuser2-password-1" });
    const em = orm.em.fork();
    await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const connection = ownerEm.create(ProviderConnection, {
        user: ownerEm.getReference(User, user.id),
        providerType: "json",
        status: "active",
        authStatus: "connected",
      } as never);
      await ownerEm.flush();

      const acctOne = ownerEm.create(Account, {
        user: ownerEm.getReference(User, user.id),
        providerConnection: connection,
        providerAccountId: "acct-1",
        accountType: "TRANSACTION",
        currency: "GBP",
      } as never);
      const acctTwo = ownerEm.create(Account, {
        user: ownerEm.getReference(User, user.id),
        providerConnection: connection,
        providerAccountId: "acct-2",
        accountType: "TRANSACTION",
        currency: "GBP",
      } as never);
      await ownerEm.flush();

      ownerEm.create(Balance, {
        account: acctOne,
        current: "10.10",
        recordedAt: new Date(),
      } as never);
      ownerEm.create(Balance, {
        account: acctTwo,
        current: "5.05",
        recordedAt: new Date(),
      } as never);
      await ownerEm.flush();
    });

    const app = buildApp(orm);
    const cookies = await login(app, "dashuser2", "dashuser2-password-1");
    const res = await request(app, { method: "GET", path: "/api/v1/dashboard/summary", cookies });
    assert.equal(res.status, 200);
    const body = res.body as {
      total_balance: string | Record<string, string>;
      activity_24h: number;
    };
    assert.equal(body.total_balance, "15.15");
    assert.equal(body.activity_24h, 0);
  } finally {
    await orm.close();
  }
});

test("getDashboardSummary: a superadmin (with no accounts of their own) gets 200 with zeroed metrics -- 403 gate deleted in Phase I.5", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, {
      username: "dashadmin1",
      password: "dashadmin1-password-1",
      isSuperadmin: true,
    });
    const app = buildApp(orm);
    const cookies = await login(app, "dashadmin1", "dashadmin1-password-1");
    const res = await request(app, { method: "GET", path: "/api/v1/dashboard/summary", cookies });
    // Phase I.5: superadmin is now a normal data user -- the `_forbid_superadmin`-style 403 gate
    // this handler had is deleted (plan §9 item 5). A superadmin with no accounts of their own and
    // no grants sees the same empty-scope summary any other such user would.
    assert.equal(res.status, 200);
    const body = res.body as { accounts_total: number; active_alarms_count: number };
    assert.equal(body.accounts_total, 0);
    assert.equal(body.active_alarms_count, 0);
  } finally {
    await orm.close();
  }
});
