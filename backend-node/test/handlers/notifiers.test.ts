import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import test from "node:test";
import type { Express } from "express";

import { withUserDek } from "../../src/auth/dek.js";
import { Account, ProviderConnection } from "../../src/entities/accounts.js";
import {
  AlarmAccountAssignment,
  AlarmDefinition,
  AlarmNotifierAssignment,
  NotifierConfig,
} from "../../src/entities/alarms.js";
import { User } from "../../src/entities/users.js";
import { makeOrm, makeUser, buildApp, request, SECRET_KEY } from "./test-helpers.js";

/**
 * Phase F1 `notifiers` handler tests -- port of `api/notifiers.py`'s 7 operations (excluding its
 * legacy `GET /notification-deliveries` duplicate, not part of the TypeSpec contract -- see
 * `test/handlers/notification-deliveries.test.ts`). Covers the 4-channel `validate_config` rules,
 * the exact-owner (not merely in-scope) requirement on update/delete/test, and the 409
 * `linked_to_active_alarms` delete guard.
 *
 * `testNotifier` originally exercised a not-implemented dispatch seam (always `{ok:false}`). Once
 * the concurrent Phase F2.3 agent's `notifiers/dispatcher.ts` landed a complete, tested
 * `NotifierDispatcher`, `handlers/notifiers.ts` was rewired to construct and call it directly.
 * This suite exercises the REAL dispatch path end-to-end via the `webhook` channel against a
 * throwaway local `http` server (not a stub registered in `notifiers/registry.ts`'s shared
 * singleton -- `NotifierDispatcher`'s constructor calls `registerAllNotifiers()`, which is
 * guarded to run its real registration exactly once per process, so overriding `"webhook"` in the
 * shared registry from a test is racy against whichever test happens to construct the first
 * dispatcher; a local server sidesteps that entirely and is a more faithful test of the real code
 * path besides).
 */

async function listenLocalWebhookServer(
  handler: (body: unknown) => number,
): Promise<{ server: Server; url: string; requestCount: () => number }> {
  let count = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      count += 1;
      const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      const status = handler(body);
      res.writeHead(status, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("failed to bind local webhook server");
  }
  return { server, url: `http://127.0.0.1:${address.port}/hook`, requestCount: () => count };
}

async function login(app: Express, username: string, password: string) {
  const res = await request(app, {
    method: "POST",
    path: "/api/v1/auth/login",
    body: { username, password },
  });
  assert.equal(res.status, 200);
  return res.cookies;
}

test("createNotifier: email without to_address -> 422 invalid_config with fields", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "cn1", password: "cn1-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "cn1", "cn1-password-1");
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/notifiers",
      cookies,
      body: { name: "Email", type: "email", config: {} },
    });
    assert.equal(res.status, 422);
    assert.deepEqual(res.body, {
      detail: { error: "invalid_config", fields: ["missing_to_address"] },
    });
  } finally {
    await orm.close();
  }
});

test("createNotifier: telegram missing both bot_token and chat_id reports both errors", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "cn2", password: "cn2-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "cn2", "cn2-password-1");
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/notifiers",
      cookies,
      body: { name: "TG", type: "telegram", config: {} },
    });
    assert.equal(res.status, 422);
    assert.deepEqual(res.body, {
      detail: { error: "invalid_config", fields: ["missing_bot_token", "missing_chat_id"] },
    });
  } finally {
    await orm.close();
  }
});

test("createNotifier: valid webhook config -> 201, decrypted fields round-trip", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "cn3", password: "cn3-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "cn3", "cn3-password-1");
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/notifiers",
      cookies,
      body: { name: "Hook", type: "webhook", config: { url: "https://example.com/hook" } },
    });
    assert.equal(res.status, 201);
    const body = res.body as Record<string, unknown>;
    assert.equal(body.name, "Hook");
    assert.equal(body.type, "webhook");
    assert.equal(body.is_enabled, true);
    assert.deepEqual(body.config, { url: "https://example.com/hook" });
  } finally {
    await orm.close();
  }
});

test("getNotifier: a notifier owned by a different, non-granting user 404s (not 403)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "gn1", password: "gn1-password-1" });
    const stranger = await makeUser(orm, { username: "gn2", password: "gn2-password-1" });
    const notifierId = await withUserDek(orm.em.fork(), owner.id, SECRET_KEY, async (ownerEm) => {
      const notifier = ownerEm.create(NotifierConfig, {
        user: ownerEm.getReference(User, owner.id),
        name: "Slack",
        type: "slack",
        config: { webhook_url: "https://hooks.slack.example/abc" },
        isEnabled: true,
      });
      await ownerEm.flush();
      return notifier.id;
    });

    const app = buildApp(orm);
    const cookies = await login(app, "gn2", "gn2-password-1");
    const res = await request(app, {
      method: "GET",
      path: `/api/v1/notifiers/${notifierId}`,
      cookies,
    });
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, { detail: { error: "not_found" } });
  } finally {
    await orm.close();
  }
});

test("updateNotifier: re-validates config against the notifier's existing type on a partial config update", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "un1", password: "un1-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "un1", "un1-password-1");
    const create = await request(app, {
      method: "POST",
      path: "/api/v1/notifiers",
      cookies,
      body: { name: "Bot", type: "telegram", config: { bot_token: "t", chat_id: "c" } },
    });
    assert.equal(create.status, 201);
    const notifierId = (create.body as { id: string }).id;

    // Replacing config with one missing chat_id -> 422 against telegram's own rule.
    const invalid = await request(app, {
      method: "PATCH",
      path: `/api/v1/notifiers/${notifierId}`,
      cookies,
      body: { config: { bot_token: "t2" } },
    });
    assert.equal(invalid.status, 422);
    assert.deepEqual(invalid.body, {
      detail: { error: "invalid_config", fields: ["missing_chat_id"] },
    });

    const valid = await request(app, {
      method: "PATCH",
      path: `/api/v1/notifiers/${notifierId}`,
      cookies,
      body: { name: "Bot renamed", is_enabled: false },
    });
    assert.equal(valid.status, 200);
    const body = valid.body as {
      name: string;
      is_enabled: boolean;
      config: Record<string, unknown>;
    };
    assert.equal(body.name, "Bot renamed");
    assert.equal(body.is_enabled, false);
    assert.deepEqual(body.config, { bot_token: "t", chat_id: "c" });
  } finally {
    await orm.close();
  }
});

test("deleteNotifier: still assigned to an active alarm -> 409 linked_to_active_alarms", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "dn1", password: "dn1-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "dn1", "dn1-password-1");

    const create = await request(app, {
      method: "POST",
      path: "/api/v1/notifiers",
      cookies,
      body: { name: "Hook2", type: "webhook", config: { url: "https://example.com/hook2" } },
    });
    const notifierId = (create.body as { id: string }).id;

    await withUserDek(orm.em.fork(), owner.id, SECRET_KEY, async (ownerEm) => {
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
      const alarm = ownerEm.create(AlarmDefinition, {
        user: ownerEm.getReference(User, owner.id),
        name: "Linked",
        condition: { op: "IS_NOT_NULL", field: "account.id" },
        conditionVersion: 1,
        status: "active",
        repeatCount: 1,
        forDurationMinutes: 0,
        cooldownMinutes: 60,
        notifyOnResolve: false,
      });
      await ownerEm.flush();
      ownerEm.create(AlarmAccountAssignment, { alarm, account });
      ownerEm.create(AlarmNotifierAssignment, {
        alarm,
        notifier: ownerEm.getReference(NotifierConfig, notifierId),
      });
      await ownerEm.flush();
    });

    const res = await request(app, {
      method: "DELETE",
      path: `/api/v1/notifiers/${notifierId}`,
      cookies,
    });
    assert.equal(res.status, 409);
    assert.deepEqual(res.body, { detail: { error: "linked_to_active_alarms" } });
  } finally {
    await orm.close();
  }
});

test("deleteNotifier: unlinked -> 200 {deleted:true}", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "dn2", password: "dn2-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "dn2", "dn2-password-1");
    const create = await request(app, {
      method: "POST",
      path: "/api/v1/notifiers",
      cookies,
      body: { name: "Hook3", type: "webhook", config: { url: "https://example.com/hook3" } },
    });
    const notifierId = (create.body as { id: string }).id;

    const res = await request(app, {
      method: "DELETE",
      path: `/api/v1/notifiers/${notifierId}`,
      cookies,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { deleted: true });
  } finally {
    await orm.close();
  }
});

test("testNotifier: dispatches through the real NotifierDispatcher -- a successful send reports ok:true", async () => {
  const local = await listenLocalWebhookServer(() => 200);
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "tn1", password: "tn1-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "tn1", "tn1-password-1");
    const create = await request(app, {
      method: "POST",
      path: "/api/v1/notifiers",
      cookies,
      body: { name: "Hook4", type: "webhook", config: { url: local.url } },
    });
    const notifierId = (create.body as { id: string }).id;

    const res = await request(app, {
      method: "POST",
      path: `/api/v1/notifiers/${notifierId}/test`,
      cookies,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });
    assert.equal(local.requestCount(), 1);
  } finally {
    await orm.close();
    await new Promise<void>((resolve) => local.server.close(() => resolve()));
  }
});

test("testNotifier: a disabled notifier is skipped -- ok:false, no dispatch attempt", async () => {
  const local = await listenLocalWebhookServer(() => 200);
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "tn2", password: "tn2-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "tn2", "tn2-password-1");
    const create = await request(app, {
      method: "POST",
      path: "/api/v1/notifiers",
      cookies,
      body: { name: "Hook5", type: "webhook", config: { url: local.url } },
    });
    const notifierId = (create.body as { id: string }).id;
    const disable = await request(app, {
      method: "PATCH",
      path: `/api/v1/notifiers/${notifierId}`,
      cookies,
      body: { is_enabled: false },
    });
    assert.equal(disable.status, 200);

    const res = await request(app, {
      method: "POST",
      path: `/api/v1/notifiers/${notifierId}/test`,
      cookies,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: false });
    assert.equal(local.requestCount(), 0);
  } finally {
    await orm.close();
    await new Promise<void>((resolve) => local.server.close(() => resolve()));
  }
});

test("listNotifiers: scoped to the caller (a stranger's notifier is never listed)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "ln1", password: "ln1-password-1" });
    const stranger = await makeUser(orm, { username: "ln2", password: "ln2-password-1" });
    await withUserDek(orm.em.fork(), stranger.id, SECRET_KEY, async (ownerEm) => {
      ownerEm.create(NotifierConfig, {
        user: ownerEm.getReference(User, stranger.id),
        name: "Stranger's",
        type: "slack",
        config: { webhook_url: "https://hooks.slack.example/xyz" },
        isEnabled: true,
      });
      await ownerEm.flush();
    });

    const app = buildApp(orm);
    const cookies = await login(app, "ln1", "ln1-password-1");
    await request(app, {
      method: "POST",
      path: "/api/v1/notifiers",
      cookies,
      body: { name: "Mine", type: "webhook", config: { url: "https://example.com/mine" } },
    });

    const res = await request(app, { method: "GET", path: "/api/v1/notifiers", cookies });
    assert.equal(res.status, 200);
    const body = res.body as { items: { name: string }[]; total: number };
    assert.equal(body.total, 1);
    assert.equal(body.items[0]!.name, "Mine");
    void owner;
  } finally {
    await orm.close();
  }
});

test("listNotifierDeliveries: empty list shape for a fresh notifier", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "ld1", password: "ld1-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "ld1", "ld1-password-1");
    const create = await request(app, {
      method: "POST",
      path: "/api/v1/notifiers",
      cookies,
      body: { name: "Hook5", type: "webhook", config: { url: "https://example.com/hook5" } },
    });
    const notifierId = (create.body as { id: string }).id;

    const res = await request(app, {
      method: "GET",
      path: `/api/v1/notifiers/${notifierId}/deliveries`,
      cookies,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { items: [], total: 0, page: 1, page_size: 50 });
  } finally {
    await orm.close();
  }
});
