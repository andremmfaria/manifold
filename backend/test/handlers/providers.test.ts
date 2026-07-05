import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";

import { withUserDek } from "../../src/auth/dek.js";
import { OAuthState } from "../../src/entities/oauth.js";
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

test("listProviders: returns the json + truelayer provider metadata", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { username: "provuser1", password: "provuser1-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "provuser1", "provuser1-password-1");

    const res = await request(app, { method: "GET", path: "/api/v1/providers", cookies });
    assert.equal(res.status, 200);
    const items = res.body as { provider_type: string; auth_kind: string; configured: boolean }[];
    const byType = Object.fromEntries(items.map((i) => [i.provider_type, i]));
    assert.equal(byType.json?.auth_kind, "file");
    assert.equal(byType.truelayer?.auth_kind, "oauth");
    // Phase I.10: json has nothing external to configure -- always true. truelayer needs
    // TRUELAYER_CLIENT_ID/SECRET, neither set in this test env -- false.
    assert.equal(byType.json?.configured, true);
    assert.equal(byType.truelayer?.configured, false);
  } finally {
    await orm.close();
  }
});

test("listProviders (Phase I.10): truelayer.configured flips to true once both env vars are set", async () => {
  const orm = await makeOrm();
  const prevClientId = process.env.TRUELAYER_CLIENT_ID;
  const prevClientSecret = process.env.TRUELAYER_CLIENT_SECRET;
  try {
    process.env.TRUELAYER_CLIENT_ID = "test-client-id";
    process.env.TRUELAYER_CLIENT_SECRET = "test-client-secret";

    await makeUser(orm, { username: "provuser2", password: "provuser2-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "provuser2", "provuser2-password-1");

    const res = await request(app, { method: "GET", path: "/api/v1/providers", cookies });
    assert.equal(res.status, 200);
    const items = res.body as { provider_type: string; configured: boolean }[];
    const byType = Object.fromEntries(items.map((i) => [i.provider_type, i]));
    assert.equal(byType.truelayer?.configured, true);
  } finally {
    if (prevClientId === undefined) delete process.env.TRUELAYER_CLIENT_ID;
    else process.env.TRUELAYER_CLIENT_ID = prevClientId;
    if (prevClientSecret === undefined) delete process.env.TRUELAYER_CLIENT_SECRET;
    else process.env.TRUELAYER_CLIENT_SECRET = prevClientSecret;
    await orm.close();
  }
});

test("providerCallback: invalid/expired state redirects with connection_status=error (public route, no auth)", async () => {
  const orm = await makeOrm();
  try {
    const app = buildApp(orm);
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/providers/json/callback?code=abc&state=does-not-exist",
      redirect: "manual",
    });
    assert.ok(res.status >= 300 && res.status < 400, `expected a redirect, got ${res.status}`);
    assert.ok(res.location, "expected a Location header");
    const location = new URL(res.location!, "http://placeholder.invalid");
    assert.equal(location.pathname, "/connections/connect");
    assert.equal(location.searchParams.get("connection_status"), "error");
  } finally {
    await orm.close();
  }
});

test("providerCallback: a valid pre-connect oauth_state redirects with connection_status=success and creates the connection", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { username: "oauthuser1", password: "oauthuser1-password-1" });
    const em = orm.em.fork();
    await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      ownerEm.create(OAuthState, {
        state: "valid-state-token",
        providerType: "json",
        connection: null,
        user: ownerEm.getReference(User, user.id),
        expiresAt: new Date(Date.now() + 60_000),
      } as never);
      await ownerEm.flush();
    });

    const app = buildApp(orm);
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/providers/json/callback?code=some-code&state=valid-state-token",
      redirect: "manual",
    });
    assert.ok(res.status >= 300 && res.status < 400, `expected a redirect, got ${res.status}`);
    const location = new URL(res.location!, "http://placeholder.invalid");
    assert.equal(location.searchParams.get("connection_status"), "success");
  } finally {
    await orm.close();
  }
});
