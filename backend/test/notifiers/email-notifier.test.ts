import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import "reflect-metadata";

import { MikroORM } from "@mikro-orm/sqlite";

import { withMasterDek } from "../../src/auth/dek.js";
import { dekMasterKey } from "../../src/crypto/encryption.js";
import { createUser } from "../../src/domain/users.js";
import { EmailSuppression, InstanceEmailSettings } from "../../src/entities/instance.js";
import { User } from "../../src/entities/users.js";
import { EmailNotifier } from "../../src/notifiers/email-notifier.js";
import { makeNotificationPayload } from "../../src/notifiers/types.js";

const SECRET_KEY = "test-secret-key-for-email-notifier-tests";

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [User, InstanceEmailSettings, EmailSuppression],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

// Golden case 20 (db-operation-inventory.md): email-suppression idempotent + suppress-on-send.
test("golden case 20: EmailNotifier.send checks suppression BEFORE reaching the transport (suppress-on-send)", async () => {
  const orm = await makeOrm();
  const realFetch = globalThis.fetch;
  const fetchCalls: string[] = [];
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    fetchCalls.push(String(input));
    return new Response(JSON.stringify({ messageId: "m1" }), { status: 200 });
  }) as typeof fetch;

  try {
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "alice", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );

    await withMasterDek(SECRET_KEY, async () => {
      em.create(InstanceEmailSettings, {
        id: "default",
        provider: "brevo",
        config: { api_key: "test-key" },
        fromAddress: "notify@example.com",
        fromName: null,
        isConfigured: true,
      });
      await em.flush();
    });

    const notifier = new EmailNotifier();
    const payload = makeNotificationPayload({
      type: "test",
      subject: "Hello",
      body: "Body text",
    });

    // Case A -- not suppressed: the notifier reaches the transport (fetch is called).
    const deliveredA = await notifier.send(payload, {
      to_address: "user@example.com",
      _em: em,
      _userId: user.id,
      _secretKey: SECRET_KEY,
    });
    assert.equal(deliveredA, true);
    assert.equal(
      fetchCalls.length,
      1,
      "transport must be reached when the address is not suppressed",
    );

    // Seed a suppression row for the same address (as the real webhook-ingest path would).
    await withMasterDek(SECRET_KEY, async () => {
      const masterKey = dekMasterKey(SECRET_KEY);
      const digest = createHmac("sha256", masterKey).update("user@example.com", "utf8").digest();
      em.create(EmailSuppression, { addressHmac: digest, reason: "bounce", source: "brevo" });
      await em.flush();
    });

    // Case B -- suppressed: send() must return false WITHOUT ever calling the transport again.
    fetchCalls.length = 0;
    const deliveredB = await notifier.send(payload, {
      to_address: "user@example.com",
      _em: em,
      _userId: user.id,
      _secretKey: SECRET_KEY,
    });
    assert.equal(deliveredB, false);
    assert.equal(
      fetchCalls.length,
      0,
      "transport must NOT be reached once the address is suppressed",
    );
  } finally {
    globalThis.fetch = realFetch;
    await orm.close();
  }
});

test("EmailNotifier.send: address matching is case-insensitive and trims whitespace", async () => {
  const orm = await makeOrm();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ messageId: "m1" }), { status: 200 })) as typeof fetch;

  try {
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "bob", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );
    await withMasterDek(SECRET_KEY, async () => {
      em.create(InstanceEmailSettings, {
        id: "default",
        provider: "brevo",
        config: { api_key: "k" },
        fromAddress: "notify@example.com",
        fromName: null,
        isConfigured: true,
      });
      const masterKey = dekMasterKey(SECRET_KEY);
      const digest = createHmac("sha256", masterKey).update("someone@example.com", "utf8").digest();
      em.create(EmailSuppression, { addressHmac: digest, reason: "complaint", source: "brevo" });
      await em.flush();
    });

    const notifier = new EmailNotifier();
    const payload = makeNotificationPayload({ type: "test", subject: "Hi", body: "b" });
    const delivered = await notifier.send(payload, {
      to_address: "  SOMEONE@Example.com  ",
      _em: em,
      _userId: user.id,
      _secretKey: SECRET_KEY,
    });
    assert.equal(delivered, false);
  } finally {
    globalThis.fetch = realFetch;
    await orm.close();
  }
});
