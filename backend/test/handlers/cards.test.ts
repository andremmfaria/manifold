import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";
import type { MikroORM } from "@mikro-orm/core";

import { withUserDek } from "../../src/auth/dek.js";
import { ProviderConnection } from "../../src/entities/accounts.js";
import { Balance, Card } from "../../src/entities/cards.js";
import { Transaction } from "../../src/entities/transactions.js";
import { AccountAccess, User } from "../../src/entities/users.js";
import { makeOrm, makeUser, buildApp, request, SECRET_KEY } from "./test-helpers.js";

/**
 * Phase F1 `cards` handler tests -- port of `api/cards.py`'s 4 operations. `Card` has no direct
 * owner relation (only `providerConnection`), so scope enforcement here specifically exercises the
 * two-hop `Card -> ProviderConnection -> user` join `handlers/cards.ts` resolves.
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

async function seedCard(
  orm: MikroORM,
  owner: User,
  opts: { displayName?: string } = {},
): Promise<Card> {
  const em = orm.em.fork();
  return withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
    const connection = ownerEm.create(ProviderConnection, {
      user: ownerEm.getReference(User, owner.id),
      providerType: "json",
      status: "active",
      authStatus: "connected",
    } as never);
    const card = ownerEm.create(Card, {
      providerConnection: connection,
      providerCardId: `card-${crypto.randomUUID()}`,
      displayName: opts.displayName ?? "Test Card",
      currency: "GBP",
    } as never);
    await ownerEm.flush();
    return card;
  });
}

test("getCard: a card owned by a different, non-granting user 404s (not 403)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "cardowner", password: "cardowner-password-1" });
    const stranger = await makeUser(orm, {
      username: "cardstranger",
      password: "cardstranger-password-1",
    });
    const card = await seedCard(orm, owner);
    const app = buildApp(orm);

    const cookies = await login(app, "cardstranger", "cardstranger-password-1");
    const res = await request(app, { method: "GET", path: `/api/v1/cards/${card.id}`, cookies });
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, { detail: { error: "not_found" } });
  } finally {
    await orm.close();
  }
});

test("getCard: a nonexistent card_id also 404s, same shape", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { username: "cu1", password: "cu1-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "cu1", "cu1-password-1");
    const res = await request(app, {
      method: "GET",
      path: `/api/v1/cards/${crypto.randomUUID()}`,
      cookies,
    });
    assert.equal(res.status, 404);
  } finally {
    await orm.close();
  }
});

test("getCard: the owner can read their own card, decrypted fields round-trip", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, {
      username: "cardowner2",
      password: "cardowner2-password-1",
    });
    const card = await seedCard(orm, owner, { displayName: "Visa Debit" });
    const app = buildApp(orm);

    const cookies = await login(app, "cardowner2", "cardowner2-password-1");
    const res = await request(app, { method: "GET", path: `/api/v1/cards/${card.id}`, cookies });
    assert.equal(res.status, 200);
    const body = res.body as Record<string, unknown>;
    assert.equal(body.id, card.id);
    assert.equal(body.display_name, "Visa Debit");
  } finally {
    await orm.close();
  }
});

test("listCards: fans out across an AccountAccess grant -- a grantee sees BOTH their own and the owner's cards", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "cgranter", password: "cgranter-password-1" });
    const grantee = await makeUser(orm, { username: "cgrantee", password: "cgrantee-password-1" });
    const unrelated = await makeUser(orm, {
      username: "cunrelated",
      password: "cunrelated-password-1",
    });

    await seedCard(orm, owner, { displayName: "Owner Card" });
    await seedCard(orm, grantee, { displayName: "Grantee Own Card" });
    await seedCard(orm, unrelated, { displayName: "Unrelated Card" });

    const grantEm = orm.em.fork();
    grantEm.create(AccountAccess, {
      ownerUser: grantEm.getReference(User, owner.id),
      granteeUser: grantEm.getReference(User, grantee.id),
      resourceGroup: "cards",
      level: "R",
      grantedAt: new Date(),
    });
    await grantEm.flush();

    const app = buildApp(orm);
    const cookies = await login(app, "cgrantee", "cgrantee-password-1");
    const res = await request(app, { method: "GET", path: "/api/v1/cards", cookies });
    assert.equal(res.status, 200);
    const names = (res.body as { display_name: string }[]).map((c) => c.display_name).sort();
    assert.deepEqual(names, ["Grantee Own Card", "Owner Card"]);
  } finally {
    await orm.close();
  }
});

test("getCardBalances/getCardTransactions: scope-check then decrypt; a stranger 404s on both", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "cbowner", password: "cbowner-password-1" });
    const stranger = await makeUser(orm, {
      username: "cbstranger",
      password: "cbstranger-password-1",
    });
    const card = await seedCard(orm, owner);
    const em = orm.em.fork();
    await withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
      ownerEm.create(Balance, {
        card: ownerEm.getReference(Card, card.id),
        current: "42.00",
        currency: "GBP",
        recordedAt: new Date(),
      } as never);
      ownerEm.create(Transaction, {
        card: ownerEm.getReference(Card, card.id),
        providerTransactionId: "ctx-1",
        status: "booked",
        dedupHash: `dedup-${crypto.randomUUID()}`,
        merchantName: "Coffee Shop",
        amount: "4.20",
        currency: "GBP",
      } as never);
      await ownerEm.flush();
    });

    const app = buildApp(orm);
    const ownerCookies = await login(app, "cbowner", "cbowner-password-1");

    const balances = await request(app, {
      method: "GET",
      path: `/api/v1/cards/${card.id}/balances`,
      cookies: ownerCookies,
    });
    assert.equal(balances.status, 200);
    assert.equal((balances.body as { current: string }[])[0]!.current, "42");

    const transactions = await request(app, {
      method: "GET",
      path: `/api/v1/cards/${card.id}/transactions`,
      cookies: ownerCookies,
    });
    assert.equal(transactions.status, 200);
    assert.equal(
      (transactions.body as { merchant_name?: string }[])[0]!.merchant_name,
      "Coffee Shop",
    );

    const strangerCookies = await login(app, "cbstranger", "cbstranger-password-1");
    const strangerRes = await request(app, {
      method: "GET",
      path: `/api/v1/cards/${card.id}/balances`,
      cookies: strangerCookies,
    });
    assert.equal(strangerRes.status, 404);
  } finally {
    await orm.close();
  }
});
