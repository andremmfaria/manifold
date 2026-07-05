import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";
import type { MikroORM } from "@mikro-orm/core";

import { withUserDek } from "../../src/auth/dek.js";
import {
  Account,
  AccountIdentity,
  AccountIdentityAssertion,
  ProviderConnection,
} from "../../src/entities/accounts.js";
import { AlarmAccountAssignment, AlarmDefinition } from "../../src/entities/alarms.js";
import { Balance, Card } from "../../src/entities/cards.js";
import { Event } from "../../src/entities/events.js";
import { OAuthState } from "../../src/entities/oauth.js";
import { DirectDebit, RecurrenceProfile, StandingOrder } from "../../src/entities/recurring.js";
import { SyncRun } from "../../src/entities/sync.js";
import { PendingTransaction, Transaction } from "../../src/entities/transactions.js";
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

async function seedConnection(
  orm: MikroORM,
  owner: User,
  opts: { providerType?: string; displayName?: string } = {},
): Promise<ProviderConnection> {
  const em = orm.em.fork();
  return withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
    const connection = ownerEm.create(ProviderConnection, {
      user: ownerEm.getReference(User, owner.id),
      providerType: opts.providerType ?? "json",
      displayName: opts.displayName ?? "Test Connection",
      status: "active",
      authStatus: "connected",
    } as never);
    await ownerEm.flush();
    return connection;
  });
}

test("listConnections: fans out across an AccountAccess grant", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "granter", password: "granter-password-1" });
    const grantee = await makeUser(orm, { username: "grantee", password: "grantee-password-1" });
    const unrelated = await makeUser(orm, { username: "unrelated", password: "unrelated-pw-1" });

    await seedConnection(orm, owner, { displayName: "Owner Conn" });
    await seedConnection(orm, grantee, { displayName: "Grantee Own Conn" });
    await seedConnection(orm, unrelated, { displayName: "Unrelated Conn" });

    const grantEm = orm.em.fork();
    grantEm.create(AccountAccess, {
      ownerUser: grantEm.getReference(User, owner.id),
      granteeUser: grantEm.getReference(User, grantee.id),
      resourceGroup: "connections",
      level: "R",
      grantedAt: new Date(),
    });
    await grantEm.flush();

    const app = buildApp(orm);
    const cookies = await login(app, "grantee", "grantee-password-1");
    const res = await request(app, { method: "GET", path: "/api/v1/connections", cookies });
    assert.equal(res.status, 200);
    const names = (res.body as { display_name: string }[]).map((c) => c.display_name).sort();
    assert.deepEqual(names, ["Grantee Own Conn", "Owner Conn"]);
  } finally {
    await orm.close();
  }
});

test("getConnection: a connection owned by a different, non-granting user 404s (not 403)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "owner1", password: "owner1-password-1" });
    const stranger = await makeUser(orm, { username: "stranger1", password: "stranger1-pw-1" });
    const connection = await seedConnection(orm, owner);
    const app = buildApp(orm);

    const cookies = await login(app, "stranger1", "stranger1-pw-1");
    const res = await request(app, {
      method: "GET",
      path: `/api/v1/connections/${connection.id}`,
      cookies,
    });
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, { detail: { error: "not_found" } });
  } finally {
    await orm.close();
  }
});

test("updateConnection: a peer with only a read-scope grant gets 403, not 404 (literal-ownership check)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "owner2", password: "owner2-password-1" });
    const grantee = await makeUser(orm, { username: "grantee2", password: "grantee2-pw-1" });
    const connection = await seedConnection(orm, owner);

    const grantEm = orm.em.fork();
    grantEm.create(AccountAccess, {
      ownerUser: grantEm.getReference(User, owner.id),
      granteeUser: grantEm.getReference(User, grantee.id),
      resourceGroup: "connections",
      level: "R",
      grantedAt: new Date(),
    });
    await grantEm.flush();

    const app = buildApp(orm);
    const cookies = await login(app, "grantee2", "grantee2-pw-1");
    const res = await request(app, {
      method: "PATCH",
      path: `/api/v1/connections/${connection.id}`,
      cookies,
      body: { display_name: "Hijacked" },
    });
    assert.equal(res.status, 403);
    assert.deepEqual(res.body, { detail: { error: "forbidden" } });
  } finally {
    await orm.close();
  }
});

test("createConnection: a JSON-provider connection is created directly; an oauth-kind provider_type is 400 use_oauth_start", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { username: "creator1", password: "creator1-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "creator1", "creator1-password-1");

    const jsonRes = await request(app, {
      method: "POST",
      path: "/api/v1/connections",
      cookies,
      body: { provider_type: "json", display_name: "My JSON Conn", config: {} },
    });
    assert.equal(jsonRes.status, 201);
    const jsonBody = jsonRes.body as { provider_type: string; status: string };
    assert.equal(jsonBody.provider_type, "json");
    assert.equal(jsonBody.status, "inactive");

    const oauthRes = await request(app, {
      method: "POST",
      path: "/api/v1/connections",
      cookies,
      body: { provider_type: "truelayer" },
    });
    assert.equal(oauthRes.status, 400);
    assert.deepEqual(
      (oauthRes.body as { detail: { error: string } }).detail.error,
      "use_oauth_start",
    );
  } finally {
    await orm.close();
  }
});

test("triggerConnectionSync: 202 with a queued SyncRun, and enqueues via the injected JobsClient", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "syncowner1", password: "syncowner1-pw-1" });
    const connection = await seedConnection(orm, owner);
    const jobsClient = new NoopJobsClient();
    const app = buildApp(orm, { jobsClient });
    const cookies = await login(app, "syncowner1", "syncowner1-pw-1");

    const res = await request(app, {
      method: "POST",
      path: `/api/v1/connections/${connection.id}/sync`,
      cookies,
    });
    assert.equal(res.status, 202);
    const body = res.body as { sync_run_id: string; status: string };
    assert.equal(body.status, "queued");
    assert.equal(jobsClient.syncCalls.length, 1);
    assert.equal(jobsClient.syncCalls[0]?.connectionId, connection.id);
    assert.equal(jobsClient.syncCalls[0]?.syncRunId, body.sync_run_id);
  } finally {
    await orm.close();
  }
});

test("importConnectionJson: a non-JSON-provider connection is 400; a JSON connection accepts the upload and returns 202", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "jsonowner1", password: "jsonowner1-pw-1" });
    const jsonConn = await seedConnection(orm, owner, { providerType: "json" });
    const oauthConn = await seedConnection(orm, owner, { providerType: "truelayer" });
    const app = buildApp(orm);
    const cookies = await login(app, "jsonowner1", "jsonowner1-pw-1");

    async function postMultipart(connectionId: string) {
      const server = app.listen(0);
      try {
        const address = server.address();
        if (address === null || typeof address === "string") {
          throw new Error("failed to bind");
        }
        const form = new FormData();
        form.append(
          "file",
          new Blob([JSON.stringify({ accounts: [] })], { type: "application/json" }),
          "data.json",
        );
        const cookieHeader = Object.entries(cookies)
          .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
          .join("; ");
        const resp = await fetch(
          `http://127.0.0.1:${address.port}/api/v1/connections/${connectionId}/json-import`,
          { method: "POST", headers: { cookie: cookieHeader }, body: form },
        );
        const text = await resp.text();
        return { status: resp.status, body: text.length > 0 ? JSON.parse(text) : undefined };
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }

    const nonJsonRes = await postMultipart(oauthConn.id);
    assert.equal(nonJsonRes.status, 400);
    assert.equal(nonJsonRes.body.detail.error, "invalid_provider_type");

    const okRes = await postMultipart(jsonConn.id);
    assert.equal(okRes.status, 202);
    assert.equal(okRes.body.status, "queued");
  } finally {
    await orm.close();
  }
});

/**
 * Golden test case 13: connection cascade delete. Seeds a connection with a full nested tree
 * (account, connection-level card, account-linked card, transaction, both balance shapes,
 * pending transaction, direct debit, standing order, recurrence profile, event, both sync-run
 * shapes, alarm-account-assignment, an identity whose master_account_id points at the account,
 * and an oauth_state) PLUS an unrelated second connection for the same user, and asserts every
 * descendant of the deleted connection is gone while the unrelated connection's own data
 * survives untouched.
 */
test("deleteConnection: cascade-deletes every dependent row (golden case 13)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, {
      username: "cascadeowner1",
      password: "cascadeowner1-pw-1",
    });
    const em = orm.em.fork();

    const seeded = await withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
      const connection = ownerEm.create(ProviderConnection, {
        user: ownerEm.getReference(User, owner.id),
        providerType: "json",
        status: "active",
        authStatus: "connected",
      } as never);
      const account = ownerEm.create(Account, {
        user: ownerEm.getReference(User, owner.id),
        providerConnection: connection,
        providerAccountId: "acct-1",
        accountType: "TRANSACTION",
        currency: "GBP",
        isActive: true,
      } as never);
      const linkedCard = ownerEm.create(Card, {
        providerConnection: connection,
        account,
        providerCardId: "card-linked",
      } as never);
      const looseCard = ownerEm.create(Card, {
        providerConnection: connection,
        providerCardId: "card-loose",
      } as never);
      await ownerEm.flush();

      ownerEm.create(Balance, { account, current: "10.00", recordedAt: new Date() } as never);
      ownerEm.create(Balance, {
        card: looseCard,
        current: "5.00",
        recordedAt: new Date(),
      } as never);
      ownerEm.create(Transaction, {
        account,
        card: linkedCard,
        providerTransactionId: "txn-1",
        status: "booked",
        dedupHash: "dedup-1",
      } as never);
      ownerEm.create(PendingTransaction, { account, providerTransactionId: "ptx-1" } as never);
      ownerEm.create(DirectDebit, { account, name: "Rent" } as never);
      ownerEm.create(StandingOrder, { account } as never);
      ownerEm.create(RecurrenceProfile, { account } as never);
      ownerEm.create(Event, {
        eventType: "transaction_detected",
        sourceType: "observed",
        account,
        user: ownerEm.getReference(User, owner.id),
        payload: {},
        occurredAt: new Date(),
        recordedAt: new Date(),
      } as never);
      ownerEm.create(SyncRun, {
        providerConnection: connection,
        account,
        status: "success",
      } as never);
      ownerEm.create(SyncRun, { providerConnection: connection, status: "queued" } as never);
      const alarm = ownerEm.create(AlarmDefinition, {
        user: ownerEm.getReference(User, owner.id),
        name: "Low balance",
      } as never);
      await ownerEm.flush();
      ownerEm.create(AlarmAccountAssignment, { alarm, account } as never);
      const identity = ownerEm.create(AccountIdentity, {
        user: ownerEm.getReference(User, owner.id),
        masterAccount: account,
        origin: "auto",
      } as never);
      await ownerEm.flush();
      account.identity = identity;
      ownerEm.create(OAuthState, {
        state: "state-token-1",
        providerType: "json",
        connection,
        user: ownerEm.getReference(User, owner.id),
        expiresAt: new Date(Date.now() + 60_000),
      } as never);
      await ownerEm.flush();

      // Unrelated second connection + account for the SAME user -- must survive the delete.
      const otherConnection = ownerEm.create(ProviderConnection, {
        user: ownerEm.getReference(User, owner.id),
        providerType: "json",
        status: "active",
        authStatus: "connected",
      } as never);
      const otherAccount = ownerEm.create(Account, {
        user: ownerEm.getReference(User, owner.id),
        providerConnection: otherConnection,
        providerAccountId: "acct-other",
        accountType: "TRANSACTION",
        currency: "GBP",
        isActive: true,
      } as never);
      await ownerEm.flush();

      return {
        connectionId: connection.id,
        accountId: account.id,
        identityId: identity.id,
        otherConnectionId: otherConnection.id,
        otherAccountId: otherAccount.id,
      };
    });

    const app = buildApp(orm);
    const cookies = await login(app, "cascadeowner1", "cascadeowner1-pw-1");
    const res = await request(app, {
      method: "DELETE",
      path: `/api/v1/connections/${seeded.connectionId}`,
      cookies,
    });
    assert.equal(res.status, 204);

    const verifyEm = orm.em.fork();
    assert.equal(await verifyEm.count(ProviderConnection, { id: seeded.connectionId } as never), 0);
    assert.equal(await verifyEm.count(Account, { id: seeded.accountId } as never), 0);
    assert.equal(
      await verifyEm.count(Card, { providerConnection: seeded.connectionId } as never),
      0,
    );
    assert.equal(await verifyEm.count(Balance, { account: seeded.accountId } as never), 0);
    assert.equal(await verifyEm.count(Transaction, { account: seeded.accountId } as never), 0);
    assert.equal(
      await verifyEm.count(PendingTransaction, { account: seeded.accountId } as never),
      0,
    );
    assert.equal(await verifyEm.count(DirectDebit, { account: seeded.accountId } as never), 0);
    assert.equal(await verifyEm.count(StandingOrder, { account: seeded.accountId } as never), 0);
    assert.equal(
      await verifyEm.count(RecurrenceProfile, { account: seeded.accountId } as never),
      0,
    );
    assert.equal(await verifyEm.count(Event, { account: seeded.accountId } as never), 0);
    assert.equal(
      await verifyEm.count(SyncRun, { providerConnection: seeded.connectionId } as never),
      0,
    );
    assert.equal(
      await verifyEm.count(AlarmAccountAssignment, { account: seeded.accountId } as never),
      0,
    );
    assert.equal(await verifyEm.count(OAuthState, { connection: seeded.connectionId } as never), 0);
    // Identity survives (identities span connections) but its master_account_id is nulled.
    const identity = await verifyEm.findOne(AccountIdentity, { id: seeded.identityId } as never);
    assert.ok(identity !== null);
    assert.equal(identity?.masterAccount, null);
    // The alarm DEFINITION itself is not part of the cascade (only the assignment row is).
    assert.equal(await verifyEm.count(AlarmDefinition, {} as never), 1);

    // Unrelated connection + account survive untouched.
    assert.equal(
      await verifyEm.count(ProviderConnection, { id: seeded.otherConnectionId } as never),
      1,
    );
    assert.equal(await verifyEm.count(Account, { id: seeded.otherAccountId } as never), 1);
  } finally {
    await orm.close();
  }
});

test("deleteConnection: also clears AccountIdentityAssertion rows referencing a removed account", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "assertowner1", password: "assertowner1-pw-1" });
    const em = orm.em.fork();
    const seeded = await withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
      const connection = ownerEm.create(ProviderConnection, {
        user: ownerEm.getReference(User, owner.id),
        providerType: "json",
        status: "active",
        authStatus: "connected",
      } as never);
      const acctA = ownerEm.create(Account, {
        user: ownerEm.getReference(User, owner.id),
        providerConnection: connection,
        providerAccountId: "acct-a",
        accountType: "TRANSACTION",
        currency: "GBP",
      } as never);
      await ownerEm.flush();
      const otherConnection = ownerEm.create(ProviderConnection, {
        user: ownerEm.getReference(User, owner.id),
        providerType: "json",
        status: "active",
        authStatus: "connected",
      } as never);
      const acctB = ownerEm.create(Account, {
        user: ownerEm.getReference(User, owner.id),
        providerConnection: otherConnection,
        providerAccountId: "acct-b",
        accountType: "TRANSACTION",
        currency: "GBP",
      } as never);
      await ownerEm.flush();
      ownerEm.create(AccountIdentityAssertion, {
        user: ownerEm.getReference(User, owner.id),
        kind: "do_not_merge",
        accountA: acctA,
        accountB: acctB,
      } as never);
      await ownerEm.flush();
      return { connectionId: connection.id };
    });

    const app = buildApp(orm);
    const cookies = await login(app, "assertowner1", "assertowner1-pw-1");
    const res = await request(app, {
      method: "DELETE",
      path: `/api/v1/connections/${seeded.connectionId}`,
      cookies,
    });
    assert.equal(res.status, 204);

    const verifyEm = orm.em.fork();
    assert.equal(await verifyEm.count(AccountIdentityAssertion, {} as never), 0);
  } finally {
    await orm.close();
  }
});
