import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createSign, generateKeyPairSync, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { SESTransport } from "../../src/email/adapters/ses.js";

/**
 * Parity inventory "email_webhooks 10" (SES slice): SES uses SNS's RSA-signed-canonical-string
 * scheme, not an HMAC secret. This test mints a real self-signed RSA cert (via the `openssl` CLI
 * -- Node has no built-in "issue a cert" API) and serves it from a local HTTP stub, monkeypatching
 * `fetch` ONLY for the `*.amazonaws.com` cert-fetch step; the canonical-string build and
 * `crypto.verify` RSA-SHA1/SHA256 call -- the actual security-relevant logic -- run unmodified.
 */

function selfSignedCertPem(privateKeyPem: string): Buffer {
  const dir = mkdtempSync(path.join(tmpdir(), "manifold-ses-cert-"));
  const keyPath = path.join(dir, "key.pem");
  const certPath = path.join(dir, "cert.pem");
  writeFileSync(keyPath, privateKeyPem);
  execFileSync("openssl", [
    "req",
    "-new",
    "-x509",
    "-key",
    keyPath,
    "-out",
    certPath,
    "-days",
    "1",
    "-subj",
    "/CN=sns.amazonaws.com",
  ]);
  return readFileSync(certPath);
}

test("SES: verifies a real RSA-SHA1-signed SNS Notification canonical string end to end", async (t) => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privateKeyPem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  const certPem = selfSignedCertPem(privateKeyPem);
  assert.equal(new X509Certificate(certPem).publicKey.asymmetricKeyType, "rsa");

  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/x-pem-file" });
    res.end(certPem);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;

  // `fetchCert` hard-requires an `*.amazonaws.com` host -- stub global fetch to redirect that
  // exact host to the local stub server while leaving everything else (canonical string build,
  // signature verification) untouched.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    const url = new URL(String(input));
    if (url.hostname.endsWith(".amazonaws.com")) {
      return realFetch(`http://127.0.0.1:${port}${url.pathname}`, init);
    }
    return realFetch(input, init);
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });

  const payload = {
    Type: "Notification",
    MessageId: "msg-1",
    TopicArn: "arn:aws:sns:us-east-1:000000000000:manifold-bounces",
    Message: JSON.stringify({ notificationType: "Bounce", bounce: { bouncedRecipients: [] } }),
    Timestamp: "2026-01-01T00:00:00.000Z",
    SignatureVersion: "1",
    Signature: "",
    SigningCertURL: "https://sns.us-east-1.amazonaws.com/cert.pem",
  };
  const canonical = ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"]
    .filter((f) => (payload as Record<string, unknown>)[f] !== undefined)
    .flatMap((f) => [f, String((payload as Record<string, unknown>)[f])])
    .join("\n")
    .concat("\n");
  const signer = createSign("RSA-SHA1");
  signer.update(canonical);
  payload.Signature = signer.sign(privateKey, "base64");

  const transport = new SESTransport({ region: "us-east-1" });
  const ok = await transport.verifyWebhook({}, Buffer.from(JSON.stringify(payload)));
  assert.equal(ok, true);

  // Tamper with the message -> canonical string changes -> signature must no longer verify.
  const tampered = { ...payload, Message: payload.Message + "x" };
  const notOk = await transport.verifyWebhook({}, Buffer.from(JSON.stringify(tampered)));
  assert.equal(notOk, false);
});

test("SES: rejects an untrusted (non-amazonaws.com) SigningCertURL host without ever fetching it", async () => {
  const transport = new SESTransport({ region: "us-east-1" });
  const payload = {
    Type: "Notification",
    MessageId: "msg-1",
    Message: "{}",
    Timestamp: "2026-01-01T00:00:00.000Z",
    SignatureVersion: "1",
    Signature: "irrelevant",
    SigningCertURL: "https://evil.example.com/cert.pem",
  };
  const ok = await transport.verifyWebhook({}, Buffer.from(JSON.stringify(payload)));
  assert.equal(ok, false);
});

test("SES: parseWebhook maps Bounce/Complaint notificationType to suppression events", () => {
  const transport = new SESTransport({ region: "us-east-1" });
  const bounceMessage = JSON.stringify({
    notificationType: "Bounce",
    bounce: { bouncedRecipients: [{ emailAddress: "a@example.com" }] },
  });
  assert.deepEqual(transport.parseWebhook({ Message: bounceMessage }), [
    { address: "a@example.com", reason: "bounce", provider: "ses" },
  ]);

  const complaintMessage = JSON.stringify({
    notificationType: "Complaint",
    complaint: { complainedRecipients: [{ emailAddress: "b@example.com" }] },
  });
  assert.deepEqual(transport.parseWebhook({ Message: complaintMessage }), [
    { address: "b@example.com", reason: "complaint", provider: "ses" },
  ]);
});
