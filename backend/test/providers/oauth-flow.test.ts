import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";

import { MikroORM } from "@mikro-orm/sqlite";
import type { EntityManager } from "@mikro-orm/core";

import { withUserDek } from "../../src/auth/dek.js";
import { createUser } from "../../src/domain/users.js";
import { Account, AccountIdentity, ProviderConnection } from "../../src/entities/accounts.js";
import { OAuthState } from "../../src/entities/oauth.js";
import { User } from "../../src/entities/users.js";
import { completeOAuthCallback } from "../../src/providers/index.js";
import { registry } from "../../src/providers/registry.js";
import type { Provider } from "../../src/providers/base.js";
import { DefaultProviderAuth } from "../../src/providers/auth/base.js";

const SECRET_KEY = "test-secret-key-for-oauth-flow-tests";
const FRONTEND_URL = "https://app.example.com";

// A fake OAuth provider standing in for TrueLayer -- exercises `completeOAuthCallback`'s own
// logic (state validation, DEK-scoped connection create/update, redirect shaping) without any
// real network call. Registered under a distinct type name ("stub-oauth") so it doesn't collide
// with the real `truelayer`/`json` registrations `registerAllProviders()` performs internally.
class StubOAuthProvider implements Provider {
  readonly providerType = "stub-oauth";
  readonly displayName = "Stub OAuth";
  readonly authKind = "oauth";
  readonly supportsPending = false;
  readonly supportsDirectDebits = false;
  readonly supportsCards = false;
  readonly supportsStandingOrders = false;
  auth = new (class extends DefaultProviderAuth {})();
  exchangeShouldFail = false;

  async getAuthUrl(): Promise<string | null> {
    return null;
  }

  async exchangeCode(): Promise<Record<string, unknown>> {
    if (this.exchangeShouldFail) {
      throw new Error("exchange failed");
    }
    return { access_token: "tok-1", refresh_token: "refresh-1", expires_in: 3600 };
  }

  async refreshIfNeeded(): Promise<Record<string, unknown>> {
    return {};
  }

  async isConnectionValid(): Promise<boolean> {
    return true;
  }

  async getAccounts() {
    return [];
  }

  async getBalances() {
    return [];
  }

  async getTransactions() {
    return [];
  }

  async getPendingTransactions() {
    return [];
  }

  async getCards() {
    return [];
  }

  async getDirectDebits() {
    return [];
  }

  async getStandingOrders() {
    return [];
  }
}

const stubProvider = new StubOAuthProvider();
registry.register("stub-oauth", () => stubProvider);

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [User, ProviderConnection, Account, AccountIdentity, OAuthState],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

async function seedOAuthState(
  em: EntityManager,
  opts: { userId: string; connectionId?: string; expiresInMs?: number },
): Promise<string> {
  const state = `state-${Math.random().toString(36).slice(2)}`;
  await withUserDek(em, opts.userId, SECRET_KEY, async (ownerEm) => {
    ownerEm.create(OAuthState, {
      state,
      providerType: "stub-oauth",
      user: ownerEm.getReference(User, opts.userId),
      connection: opts.connectionId
        ? ownerEm.getReference(ProviderConnection, opts.connectionId)
        : null,
      displayName: "My Bank",
      expiresAt: new Date(Date.now() + (opts.expiresInMs ?? 10 * 60_000)),
    });
    await ownerEm.flush();
  });
  return state;
}

// Parity inventory §9 "oauth_flow 5".

test("oauth_flow 1: first-connect creates a ProviderConnection and redirects with connection_status=success", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "alice", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );
    const state = await seedOAuthState(em, { userId: user.id });

    const result = await completeOAuthCallback("stub-oauth", {
      em,
      code: "auth-code-1",
      state,
      secretKey: SECRET_KEY,
      frontendUrl: FRONTEND_URL,
    });

    assert.equal(
      result.redirectUrl,
      `${FRONTEND_URL}/connections/connect?connection_status=success`,
    );

    const conn = await withUserDek(em, user.id, SECRET_KEY, (ownerEm) =>
      ownerEm.findOne(ProviderConnection, { user: user.id }),
    );
    assert.ok(conn !== null);
    assert.equal(conn?.status, "active");
    assert.equal(conn?.authStatus, "connected");

    const remainingStates = await em.fork().count(OAuthState, {});
    assert.equal(remainingStates, 0, "oauth_states row must be deleted after successful callback");
  } finally {
    await orm.close();
  }
});

test("oauth_flow 2: unknown/invalid state redirects with connection_status=error, no connection created", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const result = await completeOAuthCallback("stub-oauth", {
      em,
      code: "auth-code-1",
      state: "does-not-exist",
      secretKey: SECRET_KEY,
      frontendUrl: FRONTEND_URL,
    });
    assert.equal(result.redirectUrl, `${FRONTEND_URL}/connections/connect?connection_status=error`);
  } finally {
    await orm.close();
  }
});

test("oauth_flow 3: expired state redirects with connection_status=error", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "bob", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );
    const state = await seedOAuthState(em, { userId: user.id, expiresInMs: -1000 });

    const result = await completeOAuthCallback("stub-oauth", {
      em,
      code: "auth-code-1",
      state,
      secretKey: SECRET_KEY,
      frontendUrl: FRONTEND_URL,
    });
    assert.equal(result.redirectUrl, `${FRONTEND_URL}/connections/connect?connection_status=error`);

    const remaining = await em.fork().count(OAuthState, {});
    assert.equal(remaining, 1, "expired state row is left untouched, not consumed");
  } finally {
    await orm.close();
  }
});

test("oauth_flow 4: re-auth (connection_id set) updates the existing connection in place", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "carol", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );
    const existingConnId = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const conn = ownerEm.create(ProviderConnection, {
        user: ownerEm.getReference(User, user.id),
        providerType: "stub-oauth",
        status: "error",
        authStatus: "refresh_failed",
        credentialsEncrypted: { access_token: "stale" },
        config: {},
      });
      await ownerEm.flush();
      return conn.id;
    });
    const state = await seedOAuthState(em, { userId: user.id, connectionId: existingConnId });

    const result = await completeOAuthCallback("stub-oauth", {
      em,
      code: "auth-code-2",
      state,
      secretKey: SECRET_KEY,
      frontendUrl: FRONTEND_URL,
    });
    assert.equal(
      result.redirectUrl,
      `${FRONTEND_URL}/connections/connect?connection_status=success`,
    );

    const conn = await withUserDek(em, user.id, SECRET_KEY, (ownerEm) =>
      ownerEm.findOne(ProviderConnection, { id: existingConnId }),
    );
    assert.equal(conn?.status, "active");
    assert.equal(conn?.authStatus, "connected");

    const total = await em.fork().count(ProviderConnection, {});
    assert.equal(total, 1, "re-auth must not create a second connection row");
  } finally {
    await orm.close();
  }
});

test("oauth_flow 5: unknown provider type never throws -- redirects with connection_status=error", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "dave", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );
    const state = await seedOAuthState(em, { userId: user.id });

    const result = await completeOAuthCallback("totally-unregistered-provider", {
      em,
      code: "auth-code-1",
      state,
      secretKey: SECRET_KEY,
      frontendUrl: FRONTEND_URL,
    });
    assert.equal(result.redirectUrl, `${FRONTEND_URL}/connections/connect?connection_status=error`);
  } finally {
    await orm.close();
  }
});
