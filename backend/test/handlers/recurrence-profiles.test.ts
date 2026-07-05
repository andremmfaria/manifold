import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";

import { withUserDek } from "../../src/auth/dek.js";
import { Account, ProviderConnection } from "../../src/entities/accounts.js";
import { RecurrenceProfile } from "../../src/entities/recurring.js";
import { AccountAccess, User } from "../../src/entities/users.js";
import { makeOrm, makeUser, buildApp, request, SECRET_KEY } from "./test-helpers.js";

/**
 * Phase F1 `recurrence-profiles` handler tests -- port of `api/recurrence_profiles.py`'s 2
 * read-only operations. `RecurrenceProfile` has no direct `user` FK (ownership derives via its
 * `account`'s owner), so these tests exercise the join-based owner resolution explicitly, plus
 * scope fan-out via `AccountAccess` and the superadmin-forbidden gate.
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

async function seedProfile(
  orm: Awaited<ReturnType<typeof makeOrm>>,
  owner: User,
  label: string,
): Promise<string> {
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
    const profile = ownerEm.create(RecurrenceProfile, {
      account,
      label,
      cadenceDays: 30,
      cadenceStddev: "1.50",
      confidence: "0.9000",
      amountMean: "9.99",
      status: "active",
      dataSource: "detected",
    } as never);
    await ownerEm.flush();
    return profile.id;
  });
}

test("getRecurrenceProfile: owner reads decrypted fields; a non-granting stranger 404s (not 403)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "rpo1", password: "rpo1-password-1" });
    const stranger = await makeUser(orm, { username: "rps1", password: "rps1-password-1" });
    const profileId = await seedProfile(orm, owner, "Netflix");

    const app = buildApp(orm);
    const ownerCookies = await login(app, "rpo1", "rpo1-password-1");
    const ok = await request(app, {
      method: "GET",
      path: `/api/v1/recurrence-profiles/${profileId}`,
      cookies: ownerCookies,
    });
    assert.equal(ok.status, 200);
    const body = ok.body as Record<string, unknown>;
    assert.equal(body.id, profileId);
    assert.equal(body.label, "Netflix");
    assert.equal(body.cadence_days, 30);
    assert.equal(body.cadence_stddev, 1.5);
    assert.equal(body.confidence, 0.9);
    assert.equal(body.amount_mean, "9.99");

    const strangerCookies = await login(app, "rps1", "rps1-password-1");
    const forbidden = await request(app, {
      method: "GET",
      path: `/api/v1/recurrence-profiles/${profileId}`,
      cookies: strangerCookies,
    });
    assert.equal(forbidden.status, 404);
    assert.deepEqual(forbidden.body, { detail: { error: "not_found" } });
  } finally {
    await orm.close();
  }
});

test("listRecurrenceProfiles: scoped fan-out via AccountAccess grant; superadmin sees only their own (empty) scope", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "rplo1", password: "rplo1-password-1" });
    const grantee = await makeUser(orm, { username: "rplg1", password: "rplg1-password-1" });
    const unrelated = await makeUser(orm, { username: "rplu1", password: "rplu1-password-1" });
    const admin = await makeUser(orm, {
      username: "rpla1",
      password: "rpla1-password-1",
      isSuperadmin: true,
    });

    await seedProfile(orm, owner, "Owner Sub");
    await seedProfile(orm, unrelated, "Unrelated Sub");

    const grantEm = orm.em.fork();
    grantEm.create(AccountAccess, {
      ownerUser: grantEm.getReference(User, owner.id),
      granteeUser: grantEm.getReference(User, grantee.id),
      resourceGroup: "recurrence_profiles",
      level: "R",
      grantedAt: new Date(),
    });
    await grantEm.flush();

    const app = buildApp(orm);
    const cookies = await login(app, "rplg1", "rplg1-password-1");
    const res = await request(app, { method: "GET", path: "/api/v1/recurrence-profiles", cookies });
    assert.equal(res.status, 200);
    const body = res.body as { items: { label?: string }[]; total: number };
    assert.equal(body.total, 1);
    assert.equal(body.items[0]!.label, "Owner Sub");

    // Phase I.5: superadmin is now a normal data user -- the `_forbid_superadmin`-style 403 gate
    // this handler had is deleted (plan §9 item 5). With no recurrence profiles of their own and
    // no grants, a superadmin sees an empty list, not a 403.
    const adminCookies = await login(app, "rpla1", "rpla1-password-1");
    const asAdmin = await request(app, {
      method: "GET",
      path: "/api/v1/recurrence-profiles",
      cookies: adminCookies,
    });
    assert.equal(asAdmin.status, 200);
    const adminBody = asAdmin.body as { items: unknown[]; total: number };
    assert.equal(adminBody.total, 0);
  } finally {
    await orm.close();
  }
});
