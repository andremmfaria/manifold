import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import "reflect-metadata";

import { MikroORM } from "@mikro-orm/sqlite";

import { withMasterDek } from "../../src/auth/dek.js";
import { dekMasterKey } from "../../src/crypto/encryption.js";
import {
  EmailSuppression,
  EmailWebhookEvent,
  InstanceEmailSettings,
} from "../../src/entities/instance.js";
import { ingestEmailWebhookEvent } from "../../src/email/webhook-ingest.js";

const SECRET_KEY = "test-secret-key-for-webhook-ingest-tests";

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [InstanceEmailSettings, EmailSuppression, EmailWebhookEvent],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

async function seedBrevoSettings(
  em: import("@mikro-orm/core").EntityManager,
  webhookSecret: string,
) {
  await withMasterDek(SECRET_KEY, async () => {
    em.create(InstanceEmailSettings, {
      id: "default",
      provider: "brevo",
      config: { webhook_secret: webhookSecret },
      fromAddress: null,
      fromName: null,
      isConfigured: true,
    });
    await em.flush();
  });
}

// Golden case 20 (db-operation-inventory.md): email-suppression idempotency.
test("golden case 20: delivering the same bounce webhook twice creates exactly one suppression row", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const webhookSecret = "brevo-webhook-secret";
    await seedBrevoSettings(em, webhookSecret);

    const body = Buffer.from(
      JSON.stringify({ event: "hard_bounce", email: "bounced@example.com" }),
    );
    const signature = createHmac("sha256", webhookSecret).update(body).digest("hex");
    const headers = { "x-brevo-webhook-signature": signature };

    const first = await ingestEmailWebhookEvent({
      em,
      provider: "brevo",
      headers,
      rawBody: body,
      secretKey: SECRET_KEY,
    });
    assert.equal(first.status, 200);
    const second = await ingestEmailWebhookEvent({
      em,
      provider: "brevo",
      headers,
      rawBody: body,
      secretKey: SECRET_KEY,
    });
    assert.equal(second.status, 200);

    const suppressionCount = await em.fork().count(EmailSuppression, {});
    assert.equal(suppressionCount, 1, "re-delivering the same bounce must not double-insert");

    const eventCount = await em.fork().count(EmailWebhookEvent, {});
    assert.equal(
      eventCount,
      2,
      "every webhook delivery is still logged, even when suppression is a no-op",
    );
  } finally {
    await orm.close();
  }
});

test("ingestEmailWebhookEvent: unknown provider -> 404, bad signature -> 401, malformed body -> 400", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const webhookSecret = "brevo-webhook-secret";
    await seedBrevoSettings(em, webhookSecret);

    const unknown = await ingestEmailWebhookEvent({
      em,
      provider: "not-a-real-provider",
      headers: {},
      rawBody: Buffer.from("{}"),
      secretKey: SECRET_KEY,
    });
    assert.equal(unknown.status, 404);

    const badSig = await ingestEmailWebhookEvent({
      em,
      provider: "brevo",
      headers: { "x-brevo-webhook-signature": "0".repeat(64) },
      rawBody: Buffer.from(JSON.stringify({ event: "hard_bounce", email: "a@example.com" })),
      secretKey: SECRET_KEY,
    });
    assert.equal(badSig.status, 401);

    const body = Buffer.from("not json");
    const signature = createHmac("sha256", webhookSecret).update(body).digest("hex");
    const malformed = await ingestEmailWebhookEvent({
      em,
      provider: "brevo",
      headers: { "x-brevo-webhook-signature": signature },
      rawBody: body,
      secretKey: SECRET_KEY,
    });
    assert.equal(malformed.status, 400);
  } finally {
    await orm.close();
  }
});
