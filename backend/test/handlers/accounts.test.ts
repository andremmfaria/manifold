import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";
import type { MikroORM } from "@mikro-orm/core";

import { withUserDek } from "../../src/auth/dek.js";
import { Account, ProviderConnection } from "../../src/entities/accounts.js";
import { Balance } from "../../src/entities/cards.js";
import { DirectDebit, RecurrenceProfile, StandingOrder } from "../../src/entities/recurring.js";
import { PendingTransaction, Transaction } from "../../src/entities/transactions.js";
import { AccountAccess, User } from "../../src/entities/users.js";
import { makeOrm, makeUser, buildApp, request, SECRET_KEY } from "./test-helpers.js";

/**
 * Phase F1 `accounts` handler tests -- port of `api/accounts.py`'s 8 operations. Covers: scope
 * enforcement (a resource owned by a different, non-granting user 404s, not 403s), the existing
 * (not extension) whole-scope fan-out in `listAccounts`, and each nested op's basic shape.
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

/** Seeds one `ProviderConnection` + `Account` for `owner`, under `owner`'s real DEK context --
 *  matches the production handler layer's own DEK discipline (never write encrypted columns
 *  outside the resource owner's DEK context). */
async function seedAccount(
  orm: MikroORM,
  owner: User,
  opts: { displayName?: string; createdAt?: Date } = {},
): Promise<Account> {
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
      displayName: opts.displayName ?? "Test Account",
      isActive: true,
    } as never);
    await ownerEm.flush();
    if (opts.createdAt) {
      account.createdAt = opts.createdAt;
      await ownerEm.flush();
    }
    return account;
  });
}

test("getAccount: an account owned by a different, non-granting user 404s (not 403)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "owner", password: "owner-password-1" });
    const stranger = await makeUser(orm, { username: "stranger", password: "stranger-password-1" });
    const account = await seedAccount(orm, owner);
    const app = buildApp(orm);

    const cookies = await login(app, "stranger", "stranger-password-1");
    const res = await request(app, {
      method: "GET",
      path: `/api/v1/accounts/${account.id}`,
      cookies,
    });
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, { detail: { error: "not_found" } });
  } finally {
    await orm.close();
  }
});

test("getAccount: a nonexistent account_id also 404s, same shape", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { username: "u1", password: "u1-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "u1", "u1-password-1");
    const res = await request(app, {
      method: "GET",
      path: `/api/v1/accounts/${crypto.randomUUID()}`,
      cookies,
    });
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, { detail: { error: "not_found" } });
  } finally {
    await orm.close();
  }
});

test("getAccount: the owner can read their own account, decrypted fields round-trip", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "owner2", password: "owner2-password-1" });
    const account = await seedAccount(orm, owner, { displayName: "My Current Account" });
    const app = buildApp(orm);

    const cookies = await login(app, "owner2", "owner2-password-1");
    const res = await request(app, {
      method: "GET",
      path: `/api/v1/accounts/${account.id}`,
      cookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as Record<string, unknown>;
    assert.equal(body.id, account.id);
    assert.equal(body.display_name, "My Current Account");
    assert.equal(body.currency, "GBP");
    assert.equal(body.is_active, true);
  } finally {
    await orm.close();
  }
});

test("listAccounts: fans out across an AccountAccess grant -- a grantee sees BOTH their own and the owner's accounts", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "granter", password: "granter-password-1" });
    const grantee = await makeUser(orm, { username: "grantee", password: "grantee-password-1" });
    const unrelated = await makeUser(orm, {
      username: "unrelated",
      password: "unrelated-password-1",
    });

    await seedAccount(orm, owner, { displayName: "Owner Account" });
    await seedAccount(orm, grantee, { displayName: "Grantee Own Account" });
    await seedAccount(orm, unrelated, { displayName: "Unrelated Account" });

    const grantEm = orm.em.fork();
    grantEm.create(AccountAccess, {
      ownerUser: grantEm.getReference(User, owner.id),
      granteeUser: grantEm.getReference(User, grantee.id),
      resourceGroup: "accounts",
      level: "R",
      grantedAt: new Date(),
    });
    await grantEm.flush();

    const app = buildApp(orm);
    const cookies = await login(app, "grantee", "grantee-password-1");
    const res = await request(app, { method: "GET", path: "/api/v1/accounts", cookies });
    assert.equal(res.status, 200);
    const body = res.body as { items: { display_name: string }[]; total: number };
    assert.equal(body.total, 2);
    const names = body.items.map((i) => i.display_name).sort();
    assert.deepEqual(names, ["Grantee Own Account", "Owner Account"]);
  } finally {
    await orm.close();
  }
});

test("getAccountBalances: returns balances sorted by recorded_at desc, decrypted", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "balowner", password: "balowner-password-1" });
    const account = await seedAccount(orm, owner);
    const em = orm.em.fork();
    await withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
      ownerEm.create(Balance, {
        account: ownerEm.getReference(Account, account.id),
        current: "100.00",
        currency: "GBP",
        recordedAt: new Date("2024-01-01T00:00:00Z"),
      } as never);
      ownerEm.create(Balance, {
        account: ownerEm.getReference(Account, account.id),
        current: "150.00",
        currency: "GBP",
        recordedAt: new Date("2024-02-01T00:00:00Z"),
      } as never);
      await ownerEm.flush();
    });

    const app = buildApp(orm);
    const cookies = await login(app, "balowner", "balowner-password-1");
    const res = await request(app, {
      method: "GET",
      path: `/api/v1/accounts/${account.id}/balances`,
      cookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as { current: string; recorded_at: string }[];
    assert.equal(body.length, 2);
    // NOTE (flagged parity delta, not a test bug): `EncryptedDecimalType.convertToJSValue`
    // (`crypto/encrypted-types.ts`) always returns a `decimal.js` `Decimal` instance, which
    // normalizes away trailing fractional zeros on `toString()` -- Python's `str(Decimal("150.00"))`
    // preserves them, Node's `Decimal("150.00").toString()` does not (documented, accepted
    // trade-off in that file's own doc comment; out of this handler-layer's scope to change).
    assert.equal(body[0]!.current, "150");
    assert.equal(body[1]!.current, "100");
  } finally {
    await orm.close();
  }
});

test("getAccountDirectDebits/getAccountStandingOrders/getAccountPendingTransactions/getAccountTransactions: nested reads scope-check then decrypt", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "nestowner", password: "nestowner-password-1" });
    const stranger = await makeUser(orm, {
      username: "nestranger",
      password: "nestranger-password-1",
    });
    const account = await seedAccount(orm, owner);
    const em = orm.em.fork();
    await withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
      ownerEm.create(DirectDebit, {
        account: ownerEm.getReference(Account, account.id),
        name: "Gym Membership",
        amount: "25.00",
        currency: "GBP",
      } as never);
      ownerEm.create(StandingOrder, {
        account: ownerEm.getReference(Account, account.id),
        reference: "Rent",
        currency: "GBP",
      } as never);
      ownerEm.create(PendingTransaction, {
        account: ownerEm.getReference(Account, account.id),
        description: "Coffee",
        amount: "3.50",
        currency: "GBP",
      } as never);
      ownerEm.create(Transaction, {
        account: ownerEm.getReference(Account, account.id),
        providerTransactionId: "ptx-1",
        status: "booked",
        dedupHash: `dedup-${crypto.randomUUID()}`,
        description: "Supermarket",
        amount: "42.00",
        currency: "GBP",
      } as never);
      await ownerEm.flush();
    });

    const app = buildApp(orm);

    const ownerCookies = await login(app, "nestowner", "nestowner-password-1");
    const dd = await request(app, {
      method: "GET",
      path: `/api/v1/accounts/${account.id}/direct-debits`,
      cookies: ownerCookies,
    });
    assert.equal(dd.status, 200);
    assert.equal((dd.body as { name: string }[])[0]!.name, "Gym Membership");

    const so = await request(app, {
      method: "GET",
      path: `/api/v1/accounts/${account.id}/standing-orders`,
      cookies: ownerCookies,
    });
    assert.equal(so.status, 200);
    assert.equal((so.body as { reference?: string }[])[0]!.reference, "Rent");

    const pending = await request(app, {
      method: "GET",
      path: `/api/v1/accounts/${account.id}/pending`,
      cookies: ownerCookies,
    });
    assert.equal(pending.status, 200);
    assert.equal((pending.body as { description?: string }[])[0]!.description, "Coffee");

    const txns = await request(app, {
      method: "GET",
      path: `/api/v1/accounts/${account.id}/transactions`,
      cookies: ownerCookies,
    });
    assert.equal(txns.status, 200);
    const txnBody = txns.body as { description?: string; account_display_name?: string }[];
    assert.equal(txnBody[0]!.description, "Supermarket");
    // Nested listing must NOT populate account_display_name (only the top-level listing does).
    assert.equal(txnBody[0]!.account_display_name, undefined);

    // A non-granted stranger gets 404 on every nested op, never 403.
    const strangerCookies = await login(app, "nestranger", "nestranger-password-1");
    const strangerDd = await request(app, {
      method: "GET",
      path: `/api/v1/accounts/${account.id}/direct-debits`,
      cookies: strangerCookies,
    });
    assert.equal(strangerDd.status, 404);
  } finally {
    await orm.close();
  }
});

test("getAccountRecurrenceProfiles: superadmin with no grant gets 404 (out of scope), same as any other ungranted user -- 403 gate deleted in Phase I.5", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "rpowner", password: "rpowner-password-1" });
    const admin = await makeUser(orm, {
      username: "rpadmin",
      password: "rpadmin-password-1",
      isSuperadmin: true,
    });
    const account = await seedAccount(orm, owner);
    const em = orm.em.fork();
    await withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
      ownerEm.create(RecurrenceProfile, {
        account: ownerEm.getReference(Account, account.id),
        label: "Netflix",
        cadenceDays: 30,
      } as never);
      await ownerEm.flush();
    });

    const app = buildApp(orm);

    // Phase I.5: superadmin is now a normal data user with no automatic access to a peer's
    // financial data -- the old `_forbid_superadmin`-style 403 gate this handler had is deleted
    // (plan §9 item 5 / manifold-rbac-model memory doc). Without an explicit AccountAccess grant,
    // a superadmin gets the SAME 404-not-403 out-of-scope response any other ungranted caller
    // would, indistinguishable from a nonexistent account_id.
    const adminCookies = await login(app, "rpadmin", "rpadmin-password-1");
    const asAdmin = await request(app, {
      method: "GET",
      path: `/api/v1/accounts/${account.id}/recurrence-profiles`,
      cookies: adminCookies,
    });
    assert.equal(asAdmin.status, 404);

    const asAdminUnknown = await request(app, {
      method: "GET",
      path: `/api/v1/accounts/${crypto.randomUUID()}/recurrence-profiles`,
      cookies: adminCookies,
    });
    assert.equal(asAdminUnknown.status, 404);

    const ownerCookies = await login(app, "rpowner", "rpowner-password-1");
    const asOwner = await request(app, {
      method: "GET",
      path: `/api/v1/accounts/${account.id}/recurrence-profiles`,
      cookies: ownerCookies,
    });
    assert.equal(asOwner.status, 200);
    const body = asOwner.body as { items: { label?: string }[]; total: number };
    assert.equal(body.total, 1);
    assert.equal(body.items[0]!.label, "Netflix");
  } finally {
    await orm.close();
  }
});

test("getBalanceHistory (Phase I.11): sums same-currency accounts per day with forward-fill", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "histowner1", password: "histowner1-pw-1" });
    const accountA = await seedAccount(orm, owner, { displayName: "Account A" });
    const accountB = await seedAccount(orm, owner, { displayName: "Account B" });
    const em = orm.em.fork();
    await withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
      // Account A: snapshots on Jan 1 and Jan 3.
      ownerEm.create(Balance, {
        account: ownerEm.getReference(Account, accountA.id),
        current: "100.00",
        currency: "GBP",
        recordedAt: new Date("2024-01-01T00:00:00Z"),
      } as never);
      ownerEm.create(Balance, {
        account: ownerEm.getReference(Account, accountA.id),
        current: "120.00",
        currency: "GBP",
        recordedAt: new Date("2024-01-03T00:00:00Z"),
      } as never);
      // Account B: single snapshot on Jan 2 -- must forward-fill for Jan 3, and must NOT
      // contribute at all on Jan 1 (before its first snapshot).
      ownerEm.create(Balance, {
        account: ownerEm.getReference(Account, accountB.id),
        current: "50.00",
        currency: "GBP",
        recordedAt: new Date("2024-01-02T00:00:00Z"),
      } as never);
      await ownerEm.flush();
    });

    const app = buildApp(orm);
    const cookies = await login(app, "histowner1", "histowner1-pw-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/accounts/balance-history?from=2024-01-01&to=2024-01-05",
      cookies,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const points = res.body as { date: string; currency: string; total: string }[];
    const byDate = Object.fromEntries(points.map((p) => [p.date, p]));

    // Jan 1: only account A has a snapshot (100) -- B hasn't started yet.
    assert.equal(byDate["2024-01-01"]?.total, "100");
    // Jan 2: A forward-filled at 100, B starts at 50 -> 150.
    assert.equal(byDate["2024-01-02"]?.total, "150");
    // Jan 3: A updates to 120, B forward-filled at 50 -> 170.
    assert.equal(byDate["2024-01-03"]?.total, "170");
    // No snapshot changes past Jan 3 in this fixture -- no Jan 4/5 entries (only dates with an
    // actual underlying snapshot are emitted, not every calendar day in the range).
    assert.equal(byDate["2024-01-04"], undefined);
    for (const p of points) assert.equal(p.currency, "GBP");
  } finally {
    await orm.close();
  }
});

test("getBalanceHistory (Phase I.11): multi-currency accounts are grouped separately, not summed together", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "histowner2", password: "histowner2-pw-1" });
    const gbpAccount = await seedAccount(orm, owner, { displayName: "GBP account" });
    const usdAccount = await seedAccount(orm, owner, { displayName: "USD account" });
    const em = orm.em.fork();
    await withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
      ownerEm.create(Balance, {
        account: ownerEm.getReference(Account, gbpAccount.id),
        current: "100.00",
        currency: "GBP",
        recordedAt: new Date("2024-02-01T00:00:00Z"),
      } as never);
      ownerEm.create(Balance, {
        account: ownerEm.getReference(Account, usdAccount.id),
        current: "200.00",
        currency: "USD",
        recordedAt: new Date("2024-02-01T00:00:00Z"),
      } as never);
      await ownerEm.flush();
    });
    // The account's own `currency` field defaults to "GBP" in seedAccount -- override the USD
    // account's currency to match its balance rows (production data would always agree; this
    // fixture just needs the two to be consistent for the aggregate's per-currency grouping to
    // mean anything).
    await withUserDek(orm.em.fork(), owner.id, SECRET_KEY, async (ownerEm) => {
      const acct = await ownerEm.findOneOrFail(Account, { id: usdAccount.id } as never);
      acct.currency = "USD";
      await ownerEm.flush();
    });

    const app = buildApp(orm);
    const cookies = await login(app, "histowner2", "histowner2-pw-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/accounts/balance-history?from=2024-02-01&to=2024-02-01",
      cookies,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const points = res.body as { date: string; currency: string; total: string }[];
    assert.equal(points.length, 2);
    const byCurrency = Object.fromEntries(points.map((p) => [p.currency, p.total]));
    assert.equal(byCurrency.GBP, "100");
    assert.equal(byCurrency.USD, "200");
  } finally {
    await orm.close();
  }
});

test("getBalanceHistory (Phase I.11): a superadmin with no own accounts and no grants gets an empty series (404-free, not a financial-data 403)", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "histadmin", password: "histadmin-pw-1", isSuperadmin: true });
    const app = buildApp(orm);
    const cookies = await login(app, "histadmin", "histadmin-pw-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/accounts/balance-history",
      cookies,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, []);
  } finally {
    await orm.close();
  }
});
