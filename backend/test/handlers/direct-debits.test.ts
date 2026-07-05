import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";
import type { MikroORM } from "@mikro-orm/core";

import { withUserDek } from "../../src/auth/dek.js";
import { Account, ProviderConnection } from "../../src/entities/accounts.js";
import { DirectDebit } from "../../src/entities/recurring.js";
import { AccountAccess, User } from "../../src/entities/users.js";
import { makeOrm, makeUser, buildApp, request, SECRET_KEY } from "./test-helpers.js";

/**
 * Phase F1 `direct-debits` handler tests -- `GET /api/v1/direct-debits` (`listDirectDebits`), the
 * R-A EXTENSION list-ALL-accessible-scope operation (no Python equivalent; the per-account nested
 * listing stays covered by `accounts.test.ts`). Verifies the fan-out actually spans 2+ owners via
 * an `AccountAccess` grant, not just the caller's own accounts.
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

async function seedDirectDebit(
  orm: MikroORM,
  owner: User,
  account: Account,
  name: string,
): Promise<DirectDebit> {
  const em = orm.em.fork();
  return withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
    const dd = ownerEm.create(DirectDebit, {
      account: ownerEm.getReference(Account, account.id),
      name,
      amount: "9.99",
      currency: "GBP",
    } as never);
    await ownerEm.flush();
    return dd;
  });
}

test("listDirectDebits: R-a fan-out spans 2+ owners via an AccountAccess grant, never just the caller's own", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "ddgranter", password: "ddgranter-password-1" });
    const grantee = await makeUser(orm, {
      username: "ddgrantee",
      password: "ddgrantee-password-1",
    });
    const unrelated = await makeUser(orm, {
      username: "ddunrelated",
      password: "ddunrelated-password-1",
    });

    const ownerAccount = await seedAccount(orm, owner);
    const granteeAccount = await seedAccount(orm, grantee);
    const unrelatedAccount = await seedAccount(orm, unrelated);

    await seedDirectDebit(orm, owner, ownerAccount, "Owner Gym");
    await seedDirectDebit(orm, grantee, granteeAccount, "Grantee Netflix");
    await seedDirectDebit(orm, unrelated, unrelatedAccount, "Unrelated Insurance");

    const grantEm = orm.em.fork();
    grantEm.create(AccountAccess, {
      ownerUser: grantEm.getReference(User, owner.id),
      granteeUser: grantEm.getReference(User, grantee.id),
      resourceGroup: "direct_debits",
      level: "R",
      grantedAt: new Date(),
    });
    await grantEm.flush();

    const app = buildApp(orm);
    const cookies = await login(app, "ddgrantee", "ddgrantee-password-1");
    const res = await request(app, { method: "GET", path: "/api/v1/direct-debits", cookies });
    assert.equal(res.status, 200);
    const names = (res.body as { name: string }[]).map((d) => d.name).sort();
    // Both the grantee's own direct debit AND the owner's (via the grant) -- NOT the unrelated one.
    assert.deepEqual(names, ["Grantee Netflix", "Owner Gym"]);
  } finally {
    await orm.close();
  }
});

test("listDirectDebits: a caller with no accounts and no grants gets an empty list, not an error", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "ddlonely", password: "ddlonely-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "ddlonely", "ddlonely-password-1");
    const res = await request(app, { method: "GET", path: "/api/v1/direct-debits", cookies });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, []);
  } finally {
    await orm.close();
  }
});
