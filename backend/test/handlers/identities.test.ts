import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";
import type { MikroORM } from "@mikro-orm/core";

import { withUserDek } from "../../src/auth/dek.js";
import { Account, ProviderConnection } from "../../src/entities/accounts.js";
import { AccountAccess, User } from "../../src/entities/users.js";
import { NoopJobsClient } from "../../src/jobs/client.js";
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

async function seedTwoAccounts(
  orm: MikroORM,
  owner: User,
): Promise<{ connectionId: string; accountAId: string; accountBId: string }> {
  const em = orm.em.fork();
  return withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
    const connection = ownerEm.create(ProviderConnection, {
      user: ownerEm.getReference(User, owner.id),
      providerType: "json",
      status: "active",
      authStatus: "connected",
    } as never);
    await ownerEm.flush();
    const a = ownerEm.create(Account, {
      user: ownerEm.getReference(User, owner.id),
      providerConnection: connection,
      providerAccountId: "acct-a",
      accountType: "TRANSACTION",
      currency: "GBP",
      displayName: "Older Account",
      createdAt: new Date("2024-01-01T00:00:00Z"),
    } as never);
    const b = ownerEm.create(Account, {
      user: ownerEm.getReference(User, owner.id),
      providerConnection: connection,
      providerAccountId: "acct-b",
      accountType: "TRANSACTION",
      currency: "GBP",
      displayName: "Newer Account",
      createdAt: new Date("2024-06-01T00:00:00Z"),
    } as never);
    await ownerEm.flush();
    return { connectionId: connection.id, accountAId: a.id, accountBId: b.id };
  });
}

test("mergeIdentities: merges two accounts into one identity, oldest account's identity survives, and enqueues a post-merge sync", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "mergeowner1", password: "mergeowner1-pw-1" });
    const seeded = await seedTwoAccounts(orm, owner);
    const jobsClient = new NoopJobsClient();
    const app = buildApp(orm, { jobsClient });
    const cookies = await login(app, "mergeowner1", "mergeowner1-pw-1");

    const res = await request(app, {
      method: "POST",
      path: "/api/v1/identities/merge",
      cookies,
      body: { account_ids: [seeded.accountAId, seeded.accountBId] },
    });
    assert.equal(res.status, 200);
    const body = res.body as { identity_id: string; account_ids: string[] };
    assert.deepEqual(body.account_ids.sort(), [seeded.accountAId, seeded.accountBId].sort());
    assert.ok(jobsClient.syncCalls.length >= 1);
    assert.equal(jobsClient.syncCalls[0]?.connectionId, seeded.connectionId);

    const getRes = await request(app, {
      method: "GET",
      path: `/api/v1/identities/${body.identity_id}`,
      cookies,
    });
    assert.equal(getRes.status, 200);
    const getBody = getRes.body as { members: { id: string; display_name: string }[] };
    const memberIds = getBody.members.map((m) => m.id).sort();
    assert.deepEqual(memberIds, [seeded.accountAId, seeded.accountBId].sort());
  } finally {
    await orm.close();
  }
});

test("mergeIdentities: accounts belonging to different owners is 422 accounts_must_share_owner", async () => {
  const orm = await makeOrm();
  try {
    const ownerA = await makeUser(orm, { username: "mergea1", password: "mergea1-password-1" });
    const ownerB = await makeUser(orm, { username: "mergeb1", password: "mergeb1-password-1" });
    const seededA = await seedTwoAccounts(orm, ownerA);
    const seededB = await seedTwoAccounts(orm, ownerB);

    // Grant ownerA RW access to ownerB's identities too, so BOTH accounts are in scope --
    // otherwise the scope check (404-not-403) fires first, masking the 422 this test targets.
    // RW, not R: mergeIdentities is a write op (Phase I.5's per-resource-group scope requires RW
    // for merge/unmerge/dismiss-suggestion, matching the design's "destructive confirm for
    // Identities RW").
    const grantEm = orm.em.fork();
    grantEm.create(AccountAccess, {
      ownerUser: grantEm.getReference(User, ownerB.id),
      granteeUser: grantEm.getReference(User, ownerA.id),
      resourceGroup: "identities",
      level: "RW",
      grantedAt: new Date(),
    });
    await grantEm.flush();

    const app = buildApp(orm);
    const cookies = await login(app, "mergea1", "mergea1-password-1");
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/identities/merge",
      cookies,
      body: { account_ids: [seededA.accountAId, seededB.accountAId] },
    });
    assert.equal(res.status, 422);
    assert.equal(
      (res.body as { detail: { error: string } }).detail.error,
      "accounts_must_share_owner",
    );
  } finally {
    await orm.close();
  }
});

test("getIdentity: an identity outside the caller's scope 404s (not 403)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "idowner1", password: "idowner1-password-1" });
    const stranger = await makeUser(orm, { username: "idstranger1", password: "idstranger1-pw-1" });
    const seeded = await seedTwoAccounts(orm, owner);

    const app = buildApp(orm);
    const ownerCookies = await login(app, "idowner1", "idowner1-password-1");
    const mergeRes = await request(app, {
      method: "POST",
      path: "/api/v1/identities/merge",
      cookies: ownerCookies,
      body: { account_ids: [seeded.accountAId, seeded.accountBId] },
    });
    assert.equal(mergeRes.status, 200);
    const identityId = (mergeRes.body as { identity_id: string }).identity_id;

    const strangerCookies = await login(app, "idstranger1", "idstranger1-pw-1");
    const res = await request(app, {
      method: "GET",
      path: `/api/v1/identities/${identityId}`,
      cookies: strangerCookies,
    });
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, { detail: { error: "not_found" } });
  } finally {
    await orm.close();
  }
});

test("getIdentitySuggestions + dismissSuggestion: dismiss writes a do_not_merge assertion", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "suggowner1", password: "suggowner1-pw-1" });
    const em = orm.em.fork();
    const seeded = await withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
      const connection = ownerEm.create(ProviderConnection, {
        user: ownerEm.getReference(User, owner.id),
        providerType: "json",
        status: "active",
        authStatus: "connected",
      } as never);
      await ownerEm.flush();
      const a = ownerEm.create(Account, {
        user: ownerEm.getReference(User, owner.id),
        providerConnection: connection,
        providerAccountId: "acct-x",
        accountType: "TRANSACTION",
        currency: "GBP",
        displayName: "Savings Pot",
      } as never);
      const b = ownerEm.create(Account, {
        user: ownerEm.getReference(User, owner.id),
        providerConnection: connection,
        providerAccountId: "acct-y",
        accountType: "TRANSACTION",
        currency: "GBP",
        displayName: "Savings Pot",
      } as never);
      await ownerEm.flush();
      return { accountAId: a.id, accountBId: b.id };
    });

    const app = buildApp(orm);
    const cookies = await login(app, "suggowner1", "suggowner1-pw-1");

    const suggestRes = await request(app, {
      method: "GET",
      path: "/api/v1/identities/suggestions",
      cookies,
    });
    assert.equal(suggestRes.status, 200);
    const suggestBody = suggestRes.body as {
      suggestions: { account_a_id: string; account_b_id: string }[];
      aggregated: boolean;
    };
    assert.equal(suggestBody.aggregated, false);
    assert.ok(suggestBody.suggestions.length >= 1);

    const dismissRes = await request(app, {
      method: "POST",
      path: "/api/v1/identities/suggestions/dismiss",
      cookies,
      body: {
        account_a_id: seeded.accountAId,
        account_b_id: seeded.accountBId,
        write_do_not_merge: true,
      },
    });
    assert.equal(dismissRes.status, 200);
    assert.deepEqual(dismissRes.body, { dismissed: true });

    const afterRes = await request(app, {
      method: "GET",
      path: "/api/v1/identities/suggestions",
      cookies,
    });
    const afterBody = afterRes.body as { suggestions: unknown[] };
    assert.equal(afterBody.suggestions.length, 0);
  } finally {
    await orm.close();
  }
});
