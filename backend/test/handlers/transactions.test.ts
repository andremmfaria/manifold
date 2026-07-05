import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";
import type { MikroORM } from "@mikro-orm/core";

import { withUserDek } from "../../src/auth/dek.js";
import { Account, ProviderConnection } from "../../src/entities/accounts.js";
import { Transaction } from "../../src/entities/transactions.js";
import { AccountAccess, User } from "../../src/entities/users.js";
import { makeOrm, makeUser, buildApp, request, SECRET_KEY } from "./test-helpers.js";

/**
 * Phase F1 `transactions` handler tests -- `GET /api/v1/transactions` (`listTransactions`).
 * Covers: existing-parity whole-scope fan-out (account_id/status filters push down to SQL, per
 * `transactions.py`), and the R-b EXTENSION query params (`from`/`to`/`currency`/`search`) --
 * verifying they actually filter results, not just parse without error.
 */

async function login(app: Express, username: string, password: string) {
  const res = await request(app, {
    method: "POST",
    path: "/api/v1/auth/login",
    body: { username, password },
  });
  assert.equal(res.status, 200);
  return res.cookies;
}

async function seedAccount(orm: MikroORM, owner: User): Promise<Account> {
  const em = orm.em.fork();
  return withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
    const connection = ownerEm.create(ProviderConnection, {
      user: ownerEm.getReference(User, owner.id),
      providerType: "json",
      status: "active",
      authStatus: "connected",
    } as never);
    const account = ownerEm.create(Account, {
      user: ownerEm.getReference(User, owner.id),
      providerConnection: connection,
      providerAccountId: `acct-${crypto.randomUUID()}`,
      accountType: "TRANSACTION",
      currency: "GBP",
      displayName: "Main Account",
      isActive: true,
    } as never);
    await ownerEm.flush();
    return account;
  });
}

interface SeedTxnOpts {
  status?: string;
  currency?: string;
  description?: string;
  merchantName?: string;
  transactionDate?: string;
  createdAt?: Date;
  rawPayload?: unknown;
}

async function seedTransaction(
  orm: MikroORM,
  owner: User,
  account: Account,
  opts: SeedTxnOpts = {},
): Promise<Transaction> {
  const em = orm.em.fork();
  return withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
    const txn = ownerEm.create(Transaction, {
      account: ownerEm.getReference(Account, account.id),
      providerTransactionId: `ptx-${crypto.randomUUID()}`,
      status: opts.status ?? "booked",
      dedupHash: `dedup-${crypto.randomUUID()}`,
      currency: opts.currency ?? "GBP",
      description: opts.description ?? "Generic purchase",
      merchantName: opts.merchantName,
      transactionDate: opts.transactionDate,
      amount: "10.00",
      rawPayload: opts.rawPayload,
    } as never);
    await ownerEm.flush();
    if (opts.createdAt) {
      txn.createdAt = opts.createdAt;
      await ownerEm.flush();
    }
    return txn;
  });
}

test("listTransactions: fans out across an AccountAccess grant and populates account_display_name (top-level only)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "txowner", password: "txowner-password-1" });
    const grantee = await makeUser(orm, {
      username: "txgrantee",
      password: "txgrantee-password-1",
    });
    const ownerAccount = await seedAccount(orm, owner);
    const granteeAccount = await seedAccount(orm, grantee);
    await seedTransaction(orm, owner, ownerAccount, { description: "Owner txn" });
    await seedTransaction(orm, grantee, granteeAccount, { description: "Grantee txn" });

    const grantEm = orm.em.fork();
    grantEm.create(AccountAccess, {
      ownerUser: grantEm.getReference(User, owner.id),
      granteeUser: grantEm.getReference(User, grantee.id),
      resourceGroup: "transactions",
      level: "R",
      grantedAt: new Date(),
    });
    await grantEm.flush();

    const app = buildApp(orm);
    const cookies = await login(app, "txgrantee", "txgrantee-password-1");
    const res = await request(app, { method: "GET", path: "/api/v1/transactions", cookies });
    assert.equal(res.status, 200);
    const body = res.body as { description?: string; account_display_name?: string }[];
    assert.equal(body.length, 2);
    for (const item of body) {
      assert.equal(item.account_display_name, "Main Account");
    }
    const descriptions = body.map((i) => i.description).sort();
    assert.deepEqual(descriptions, ["Grantee txn", "Owner txn"]);
  } finally {
    await orm.close();
  }
});

test("listTransactions: account_id and status filters push down (existing parity behavior)", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, {
      username: "txfilteruser",
      password: "txfilteruser-password-1",
    });
    const accountA = await seedAccount(orm, user);
    const accountB = await seedAccount(orm, user);
    await seedTransaction(orm, user, accountA, { description: "A booked", status: "booked" });
    await seedTransaction(orm, user, accountA, { description: "A pending", status: "pending" });
    await seedTransaction(orm, user, accountB, { description: "B booked", status: "booked" });

    const app = buildApp(orm);
    const cookies = await login(app, "txfilteruser", "txfilteruser-password-1");

    const byAccount = await request(app, {
      method: "GET",
      path: `/api/v1/transactions?account_id=${accountA.id}`,
      cookies,
    });
    assert.equal(byAccount.status, 200);
    assert.equal((byAccount.body as unknown[]).length, 2);

    const byStatus = await request(app, {
      method: "GET",
      path: "/api/v1/transactions?status=pending",
      cookies,
    });
    assert.equal(byStatus.status, 200);
    const statusBody = byStatus.body as { description?: string }[];
    assert.equal(statusBody.length, 1);
    assert.equal(statusBody[0]!.description, "A pending");
  } finally {
    await orm.close();
  }
});

test("listTransactions: R-b currency filter actually filters (not just parses)", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, {
      username: "txcurrencyuser",
      password: "txcurrencyuser-password-1",
    });
    const account = await seedAccount(orm, user);
    await seedTransaction(orm, user, account, { description: "GBP txn", currency: "GBP" });
    await seedTransaction(orm, user, account, { description: "USD txn", currency: "USD" });

    const app = buildApp(orm);
    const cookies = await login(app, "txcurrencyuser", "txcurrencyuser-password-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/transactions?currency=USD",
      cookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as { description?: string; currency?: string }[];
    assert.equal(body.length, 1);
    assert.equal(body[0]!.description, "USD txn");
  } finally {
    await orm.close();
  }
});

test("listTransactions: R-b search filter matches description OR merchant_name, case-insensitively", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, {
      username: "txsearchuser",
      password: "txsearchuser-password-1",
    });
    const account = await seedAccount(orm, user);
    await seedTransaction(orm, user, account, {
      description: "Weekly Groceries",
      merchantName: "Tesco",
    });
    await seedTransaction(orm, user, account, {
      description: "Streaming",
      merchantName: "Netflix",
    });
    await seedTransaction(orm, user, account, {
      description: "Petrol",
      merchantName: "TESCO Fuel",
    });

    const app = buildApp(orm);
    const cookies = await login(app, "txsearchuser", "txsearchuser-password-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/transactions?search=tesco",
      cookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as { description?: string }[];
    assert.equal(body.length, 2);
    const descriptions = body.map((i) => i.description).sort();
    assert.deepEqual(descriptions, ["Petrol", "Weekly Groceries"]);
  } finally {
    await orm.close();
  }
});

test("listTransactions: R-b date-range (from/to) filters against transaction_date", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { username: "txdateuser", password: "txdateuser-password-1" });
    const account = await seedAccount(orm, user);
    await seedTransaction(orm, user, account, {
      description: "January",
      transactionDate: "2024-01-15",
    });
    await seedTransaction(orm, user, account, {
      description: "June",
      transactionDate: "2024-06-15",
    });
    await seedTransaction(orm, user, account, {
      description: "December",
      transactionDate: "2024-12-15",
    });

    const app = buildApp(orm);
    const cookies = await login(app, "txdateuser", "txdateuser-password-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/transactions?from=2024-03-01&to=2024-09-01",
      cookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as { description?: string }[];
    assert.equal(body.length, 1);
    assert.equal(body[0]!.description, "June");
  } finally {
    await orm.close();
  }
});

test("listTransactions: raw_payload (item 2b) round-trips the decrypted provider payload verbatim, and is absent when never set", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, {
      username: "txrawpayload",
      password: "txrawpayload-password-1",
    });
    const account = await seedAccount(orm, user);
    await seedTransaction(orm, user, account, {
      description: "With payload",
      rawPayload: { provider: "json", transaction_id: "abc123", nested: { ok: true } },
    });
    await seedTransaction(orm, user, account, { description: "No payload" });

    const app = buildApp(orm);
    const cookies = await login(app, "txrawpayload", "txrawpayload-password-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/transactions",
      cookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as { description?: string; raw_payload?: unknown }[];
    const withPayload = body.find((t) => t.description === "With payload");
    const withoutPayload = body.find((t) => t.description === "No payload");
    assert.deepEqual(withPayload?.raw_payload, {
      provider: "json",
      transaction_id: "abc123",
      nested: { ok: true },
    });
    assert.equal(withoutPayload?.raw_payload, undefined);
  } finally {
    await orm.close();
  }
});
