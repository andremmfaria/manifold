import { X509Certificate, verify as cryptoVerify } from "node:crypto";

import { SESClient, SendEmailCommand } from "@aws-sdk/client-ses";

import type { EmailTransport, SuppressionEvent } from "../base.js";
import type { EmailMessage } from "../message.js";

/**
 * Node port of `manifold.email.adapters.ses.SESTransport`, including SNS message-signature
 * verification (security-relevant -- ported field-for-field against AWS's documented canonical
 * string / cert-host-allowlist / SHA1-vs-SHA256 rules, not reimplemented from general knowledge).
 * Uses `@aws-sdk/client-ses` (v3) in place of `aiobotocore`, and Node's built-in `crypto.
 * X509Certificate` (no extra x509-parsing dependency needed -- available since Node 15.6) in
 * place of `cryptography.x509.load_pem_x509_certificate`.
 */

const CERT_TTL_MS = 24 * 60 * 60 * 1000;
const certCache = new Map<string, { pem: Buffer; fetchedAt: number }>();

// SNS canonical string fields, exact documented order (AWS SNS "verify signature" docs) --
// `Subject` is present only on Notification-type messages that had one, matching Python's
// "each field present, in this order" rule (absent fields are skipped, not written as empty).
const NOTIFICATION_FIELDS = ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"];
const SUBSCRIPTION_FIELDS = [
  "Message",
  "MessageId",
  "SubscribeURL",
  "Timestamp",
  "Token",
  "TopicArn",
  "Type",
];

export class SESTransport implements EmailTransport {
  constructor(
    private readonly config: Record<string, unknown>,
    private readonly injectedClient?: SESClient,
  ) {}

  validateConfig(config: Record<string, unknown>): string[] {
    return config.region ? [] : ["missing_region"];
  }

  async send(msg: EmailMessage): Promise<string> {
    const cfg = this.config;
    const region = String(cfg.region);
    const accessKeyId = cfg.access_key_id ? String(cfg.access_key_id) : undefined;
    const secretAccessKey = cfg.secret_access_key ? String(cfg.secret_access_key) : undefined;

    const body: {
      Subject: { Data: string };
      Body: { Html: { Data: string }; Text?: { Data: string } };
    } = {
      Subject: { Data: msg.subject },
      Body: { Html: { Data: msg.htmlBody } },
    };
    if (msg.textBody) {
      body.Body.Text = { Data: msg.textBody };
    }

    const client =
      this.injectedClient ??
      new SESClient({
        region,
        credentials: accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined,
        maxAttempts: 1,
      });

    try {
      const response = await client.send(
        new SendEmailCommand({
          Source: msg.fromAddress ?? "",
          Destination: { ToAddresses: msg.to },
          Message: body,
          ReplyToAddresses: msg.replyTo ? [msg.replyTo] : undefined,
        }),
      );
      return response.MessageId ?? "";
    } catch (exc) {
      throw wrapCredError(exc);
    } finally {
      if (!this.injectedClient) {
        client.destroy();
      }
    }
  }

  async verifyWebhook(_headers: Record<string, string>, body: Buffer): Promise<boolean> {
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(body.toString("utf8"));
    } catch {
      return false;
    }

    const msgType = String(payload.Type ?? "");
    if (msgType === "SubscriptionConfirmation") {
      const valid = await verifySnsSignature(payload);
      if (valid) {
        const subscribeUrl = String(payload.SubscribeURL ?? "");
        if (subscribeUrl) {
          await confirmSubscription(subscribeUrl);
        }
      }
      return valid;
    }
    if (msgType === "Notification") {
      return verifySnsSignature(payload);
    }
    return false;
  }

  parseWebhook(payload: Record<string, unknown>): SuppressionEvent[] {
    const rawMessage = payload.Message;
    if (!rawMessage) {
      return [];
    }
    let inner: Record<string, unknown>;
    try {
      inner = JSON.parse(String(rawMessage));
    } catch {
      return [];
    }

    const notificationType = String(inner.notificationType ?? inner.eventType ?? "");
    const events: SuppressionEvent[] = [];

    if (notificationType === "Bounce") {
      const bounce = (inner.bounce as Record<string, unknown>) ?? {};
      for (const recipient of (bounce.bouncedRecipients as Record<string, unknown>[]) ?? []) {
        const address = String(recipient.emailAddress ?? "");
        if (address) {
          events.push({ address, reason: "bounce", provider: "ses" });
        }
      }
    } else if (notificationType === "Complaint") {
      const complaint = (inner.complaint as Record<string, unknown>) ?? {};
      for (const recipient of (complaint.complainedRecipients as Record<string, unknown>[]) ?? []) {
        const address = String(recipient.emailAddress ?? "");
        if (address) {
          events.push({ address, reason: "complaint", provider: "ses" });
        }
      }
    }
    return events;
  }
}

function wrapCredError(exc: unknown): Error {
  const name = exc instanceof Error ? exc.name : "";
  if (
    name.includes("CredentialsProviderError") ||
    name.includes("NoCredentials") ||
    name.includes("Timeout")
  ) {
    return new Error(`SES: no credentials and IAM metadata unavailable: ${String(exc)}`);
  }
  return exc instanceof Error ? exc : new Error(String(exc));
}

function buildCanonicalString(payload: Record<string, unknown>, fields: string[]): string {
  const parts: string[] = [];
  for (const field of fields) {
    const value = payload[field];
    if (value !== undefined && value !== null) {
      parts.push(field);
      parts.push(String(value));
    }
  }
  return parts.length > 0 ? `${parts.join("\n")}\n` : "";
}

async function fetchCert(url: string): Promise<Buffer> {
  const parsed = new URL(url);
  if (!parsed.hostname.endsWith(".amazonaws.com")) {
    throw new Error(`SNS cert URL host not trusted: ${parsed.hostname}`);
  }

  const cached = certCache.get(url);
  if (cached && Date.now() - cached.fetchedAt < CERT_TTL_MS) {
    return cached.pem;
  }

  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) {
    throw new Error(`failed to fetch SNS signing cert: ${response.status}`);
  }
  const pem = Buffer.from(await response.arrayBuffer());
  certCache.set(url, { pem, fetchedAt: Date.now() });
  return pem;
}

async function verifySnsSignature(payload: Record<string, unknown>): Promise<boolean> {
  try {
    const sigVersion = String(payload.SignatureVersion ?? "1");
    const certUrl = String(payload.SigningCertURL ?? "");
    const signatureB64 = String(payload.Signature ?? "");

    const pem = await fetchCert(certUrl);
    const cert = new X509Certificate(pem);
    const publicKey = cert.publicKey;
    if (publicKey.asymmetricKeyType !== "rsa") {
      // SNS signing certificates are always RSA.
      return false;
    }

    const msgType = String(payload.Type ?? "");
    const fields = msgType === "Notification" ? NOTIFICATION_FIELDS : SUBSCRIPTION_FIELDS;
    const canonical = buildCanonicalString(payload, fields);
    const signature = Buffer.from(signatureB64, "base64");

    // SNS SignatureVersion "1" mandates SHA1; "2" is SHA256 -- ported exactly, not "upgraded",
    // since the signing side (AWS) chooses the algorithm, not this verifier.
    const algorithm = sigVersion === "2" ? "RSA-SHA256" : "RSA-SHA1";
    return cryptoVerify(algorithm, Buffer.from(canonical, "utf8"), publicKey, signature);
  } catch {
    return false;
  }
}

async function confirmSubscription(url: string): Promise<void> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(5000) });
  } catch {
    // Fire-and-forget, matching Python's own swallow-all-errors behavior.
  }
}
