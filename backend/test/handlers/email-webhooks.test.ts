import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import { makeOrm, buildApp, request, SECRET_KEY } from "./test-helpers.js";
import {
  EmailSuppression,
  EmailWebhookEvent,
  InstanceEmailSettings,
} from "../../src/entities/instance.js";
import { withMasterDek } from "../../src/auth/dek.js";

/**
 * Integration-follow-up note: this suite originally exercised a permissive placeholder verifier
 * (no real signature check). Once the concurrent Phase F2.3 agent's `src/email/` transport
 * registry landed, `handlers/email-webhooks.ts` was rewired to delegate to the real
 * `email/webhook-ingest.ts::ingestEmailWebhookEvent` (already unit-tested against every transport
 * in `test/email/*.test.ts`) -- this suite now proves the HTTP route wires that real service
 * correctly (signed request -> 200 + persisted event/suppression; unsigned/mismatched -> 401;
 * unknown provider -> 404), rather than re-testing per-provider signature math.
 */

async function seedBrevoSettings(orm: Awaited<ReturnType<typeof makeOrm>>, webhookSecret: string) {
  const em = orm.em.fork();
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

test("ingestEmailWebhook: a correctly-signed brevo webhook is accepted, persists the event, and is public (no auth)", async () => {
  const orm = await makeOrm();
  try {
    const webhookSecret = "brevo-webhook-secret";
    await seedBrevoSettings(orm, webhookSecret);
    const app = buildApp(orm);

    const bodyObj = { event: "hard_bounce", email: "bounced@example.com" };
    const bodyBuf = Buffer.from(JSON.stringify(bodyObj));
    const signature = createHmac("sha256", webhookSecret).update(bodyBuf).digest("hex");

    const res = await request(app, {
      method: "POST",
      path: "/api/v1/email/webhooks/brevo",
      body: bodyObj,
      headers: { "x-brevo-webhook-signature": signature },
    });
    assert.equal(res.status, 200);

    const em = orm.em.fork();
    const [events, suppressions] = await withMasterDek(SECRET_KEY, () =>
      Promise.all([em.find(EmailWebhookEvent, {}), em.find(EmailSuppression, {})]),
    );
    assert.equal(events.length, 1);
    assert.equal(events[0]!.provider, "brevo");
    assert.equal(suppressions.length, 1);
  } finally {
    await orm.close();
  }
});

test("ingestEmailWebhook: an unsigned/mismatched-signature request 401s and persists nothing", async () => {
  const orm = await makeOrm();
  try {
    await seedBrevoSettings(orm, "brevo-webhook-secret");
    const app = buildApp(orm);

    const res = await request(app, {
      method: "POST",
      path: "/api/v1/email/webhooks/brevo",
      body: { event: "hard_bounce", email: "bounced@example.com" },
      headers: { "x-brevo-webhook-signature": "not-the-real-signature" },
    });
    assert.equal(res.status, 401);

    const em = orm.em.fork();
    const events = await withMasterDek(SECRET_KEY, () => em.find(EmailWebhookEvent, {}));
    assert.equal(events.length, 0);
  } finally {
    await orm.close();
  }
});

test("ingestEmailWebhook: an unrecognized provider -> 404", async () => {
  const orm = await makeOrm();
  try {
    const app = buildApp(orm);
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/email/webhooks/not-a-real-provider",
      body: { anything: "else" },
    });
    assert.equal(res.status, 404);
  } finally {
    await orm.close();
  }
});

test("ingestEmailWebhook: re-delivering the same bounce webhook twice creates exactly one suppression row (golden case 20, at HTTP level)", async () => {
  const orm = await makeOrm();
  try {
    const webhookSecret = "brevo-webhook-secret";
    await seedBrevoSettings(orm, webhookSecret);
    const app = buildApp(orm);

    const bodyObj = { event: "hard_bounce", email: "duplicate@example.com" };
    const bodyBuf = Buffer.from(JSON.stringify(bodyObj));
    const signature = createHmac("sha256", webhookSecret).update(bodyBuf).digest("hex");

    for (let i = 0; i < 2; i += 1) {
      const res = await request(app, {
        method: "POST",
        path: "/api/v1/email/webhooks/brevo",
        body: bodyObj,
        headers: { "x-brevo-webhook-signature": signature },
      });
      assert.equal(res.status, 200);
    }

    const em = orm.em.fork();
    const suppressions = await withMasterDek(SECRET_KEY, () => em.find(EmailSuppression, {}));
    assert.equal(suppressions.length, 1);
  } finally {
    await orm.close();
  }
});
