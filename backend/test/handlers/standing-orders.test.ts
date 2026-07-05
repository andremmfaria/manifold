import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";
import type { MikroORM } from "@mikro-orm/core";

import { withUserDek } from "../../src/auth/dek.js";
import { Account, ProviderConnection } from "../../src/entities/accounts.js";
import { StandingOrder } from "../../src/entities/recurring.js";
import { AccountAccess, User } from "../../src/entities/users.js";
import { makeOrm, makeUser, buildApp, request, SECRET_KEY } from "./test-helpers.js";

/**
 * Phase F1 `standing-orders` handler tests -- `GET /api/v1/standing-orders`
 * (`listStandingOrders`), the R-A EXTENSION list-ALL-accessible-scope operation (no Python
 * equivalent; the per-account nested listing stays covered by `accounts.test.ts`). Verifies the
 * fan-out actually spans 2+ owners via an `AccountAccess` grant, not just the caller's own accounts.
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
      isActive: true,
    } as never);
    await ownerEm.flush();
    return account;
  });
}

async function seedStandingOrder(
  orm: MikroORM,
  owner: User,
  account: Account,
  reference: string,
): Promise<StandingOrder> {
  const em = orm.em.fork();
  return withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
    const so = ownerEm.create(StandingOrder, {
      account: ownerEm.getReference(Account, account.id),
      reference,
      currency: "GBP",
    } as never);
    await ownerEm.flush();
    return so;
  });
}

test("listStandingOrders: R-a fan-out spans 2+ owners via an AccountAccess grant, never just the caller's own", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "sogranter", password: "sogranter-password-1" });
    const grantee = await makeUser(orm, {
      username: "sograntee",
      password: "sograntee-password-1",
    });
    const unrelated = await makeUser(orm, {
      username: "sounrelated",
      password: "sounrelated-password-1",
    });

    const ownerAccount = await seedAccount(orm, owner);
    const granteeAccount = await seedAccount(orm, grantee);
    const unrelatedAccount = await seedAccount(orm, unrelated);

    await seedStandingOrder(orm, owner, ownerAccount, "Owner Rent");
    await seedStandingOrder(orm, grantee, granteeAccount, "Grantee Savings");
    await seedStandingOrder(orm, unrelated, unrelatedAccount, "Unrelated Mortgage");

    const grantEm = orm.em.fork();
    grantEm.create(AccountAccess, {
      ownerUser: grantEm.getReference(User, owner.id),
      granteeUser: grantEm.getReference(User, grantee.id),
      resourceGroup: "standing_orders",
      level: "R",
      grantedAt: new Date(),
    });
    await grantEm.flush();

    const app = buildApp(orm);
    const cookies = await login(app, "sograntee", "sograntee-password-1");
    const res = await request(app, { method: "GET", path: "/api/v1/standing-orders", cookies });
    assert.equal(res.status, 200);
    const references = (res.body as { reference?: string }[]).map((s) => s.reference).sort();
    assert.deepEqual(references, ["Grantee Savings", "Owner Rent"]);
  } finally {
    await orm.close();
  }
});

test("listStandingOrders: a caller with no accounts and no grants gets an empty list, not an error", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "solonely", password: "solonely-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "solonely", "solonely-password-1");
    const res = await request(app, { method: "GET", path: "/api/v1/standing-orders", cookies });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, []);
  } finally {
    await orm.close();
  }
});
