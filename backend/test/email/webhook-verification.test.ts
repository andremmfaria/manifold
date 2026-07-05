import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import { BrevoTransport } from "../../src/email/adapters/brevo.js";
import { MailgunTransport } from "../../src/email/adapters/mailgun.js";
import { PostmarkTransport } from "../../src/email/adapters/postmark.js";
import { ResendTransport } from "../../src/email/adapters/resend.js";

// Parity inventory "email_webhooks 10" (signature-verification slice) -- one accept + one reject
// case per HTTP-based transport, using real-shaped headers/bodies (SES is covered separately in
// ses-webhook.test.ts since it needs a real X.509 cert + RSA keypair, not just an HMAC secret).

test("Brevo: accepts a correctly HMAC-SHA256-signed body, rejects a tampered one", async () => {
  const secret = "brevo-webhook-secret";
  const transport = new BrevoTransport({ webhook_secret: secret });
  const body = Buffer.from(JSON.stringify({ event: "hard_bounce", email: "a@example.com" }));
  const signature = createHmac("sha256", secret).update(body).digest("hex");

  assert.equal(
    await transport.verifyWebhook({ "X-Brevo-Webhook-Signature": signature }, body),
    true,
  );
  assert.equal(
    await transport.verifyWebhook({ "X-Brevo-Webhook-Signature": "0".repeat(64) }, body),
    false,
  );
  assert.equal(await transport.verifyWebhook({}, body), false, "missing signature header rejects");
});

test("Brevo: parseWebhook maps hard_bounce/spam to bounce/complaint", () => {
  const transport = new BrevoTransport({});
  assert.deepEqual(transport.parseWebhook({ event: "hard_bounce", email: "a@example.com" }), [
    { address: "a@example.com", reason: "bounce", provider: "brevo" },
  ]);
  assert.deepEqual(transport.parseWebhook({ event: "spam", email: "b@example.com" }), [
    { address: "b@example.com", reason: "complaint", provider: "brevo" },
  ]);
  assert.deepEqual(transport.parseWebhook({ event: "delivered", email: "c@example.com" }), []);
});

test("Mailgun: verifies the in-body timestamp+token HMAC signature", async () => {
  const signingKey = "mailgun-signing-key";
  const transport = new MailgunTransport({ webhook_signing_key: signingKey });
  const timestamp = "1735689600";
  const token = "abc123token";
  const signature = createHmac("sha256", signingKey).update(`${timestamp}${token}`).digest("hex");
  const body = Buffer.from(
    JSON.stringify({
      signature: { timestamp, token, signature },
      "event-data": { event: "failed", severity: "permanent", recipient: "a@example.com" },
    }),
  );

  assert.equal(await transport.verifyWebhook({}, body), true);

  const tamperedBody = Buffer.from(
    JSON.stringify({
      signature: { timestamp, token, signature: "0".repeat(64) },
      "event-data": { event: "failed", severity: "permanent", recipient: "a@example.com" },
    }),
  );
  assert.equal(await transport.verifyWebhook({}, tamperedBody), false);
});

test("Mailgun: parseWebhook handles the modern event-data envelope for bounce/complaint", () => {
  const transport = new MailgunTransport({});
  assert.deepEqual(
    transport.parseWebhook({
      "event-data": { event: "failed", severity: "permanent", recipient: "a@example.com" },
    }),
    [{ address: "a@example.com", reason: "bounce", provider: "mailgun" }],
  );
  assert.deepEqual(
    transport.parseWebhook({ "event-data": { event: "complained", recipient: "b@example.com" } }),
    [{ address: "b@example.com", reason: "complaint", provider: "mailgun" }],
  );
});

test("Postmark: accepts an exact static-token match, rejects any mismatch", async () => {
  const token = "postmark-static-token";
  const transport = new PostmarkTransport({ webhook_token: token });
  assert.equal(
    await transport.verifyWebhook({ "X-Postmark-Signature": token }, Buffer.from("{}")),
    true,
  );
  assert.equal(
    await transport.verifyWebhook({ "X-Postmark-Signature": "wrong" }, Buffer.from("{}")),
    false,
  );
});

test("Postmark: parseWebhook maps RecordType Bounce/SpamComplaint", () => {
  const transport = new PostmarkTransport({});
  assert.deepEqual(transport.parseWebhook({ RecordType: "Bounce", Email: "a@example.com" }), [
    { address: "a@example.com", reason: "bounce", provider: "postmark" },
  ]);
  assert.deepEqual(
    transport.parseWebhook({ RecordType: "SpamComplaint", Email: "b@example.com" }),
    [{ address: "b@example.com", reason: "complaint", provider: "postmark" }],
  );
});

test("Resend: verifies the Svix v1 HMAC-SHA256 signature scheme (whsec_ prefix stripped, base64 secret)", async () => {
  const rawSecretBytes = Buffer.from("resend-svix-secret-bytes-000000");
  const secret = `whsec_${rawSecretBytes.toString("base64")}`;
  const transport = new ResendTransport({ webhook_secret: secret });

  const svixId = "msg_1";
  const svixTimestamp = "1735689600";
  const body = Buffer.from(
    JSON.stringify({ type: "email.bounced", data: { to: "a@example.com" } }),
  );
  const signedPayload = `${svixId}.${svixTimestamp}.${body.toString("utf8")}`;
  const digest = createHmac("sha256", rawSecretBytes).update(signedPayload, "utf8").digest();
  const validSig = `v1,${digest.toString("base64")}`;

  assert.equal(
    await transport.verifyWebhook(
      { "svix-id": svixId, "svix-timestamp": svixTimestamp, "svix-signature": validSig },
      body,
    ),
    true,
  );
  assert.equal(
    await transport.verifyWebhook(
      {
        "svix-id": svixId,
        "svix-timestamp": svixTimestamp,
        "svix-signature": "v1,dGFtcGVyZWQ=",
      },
      body,
    ),
    false,
  );
});

test("Resend: parseWebhook maps email.bounced/email.complained, accepts string or array `to`", () => {
  const transport = new ResendTransport({});
  assert.deepEqual(
    transport.parseWebhook({ type: "email.bounced", data: { to: "a@example.com" } }),
    [{ address: "a@example.com", reason: "bounce", provider: "resend" }],
  );
  assert.deepEqual(
    transport.parseWebhook({
      type: "email.complained",
      data: { to: ["b@example.com", "c@example.com"] },
    }),
    [
      { address: "b@example.com", reason: "complaint", provider: "resend" },
      { address: "c@example.com", reason: "complaint", provider: "resend" },
    ],
  );
  assert.deepEqual(transport.parseWebhook({ type: "email.delivered", data: {} }), []);
});
