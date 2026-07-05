import { createHmac } from "node:crypto";

import type { EmailTransport, SuppressionEvent } from "../base.js";
import type { EmailMessage } from "../message.js";
import { normalizeHeaders, safeCompare } from "./_util.js";

const BREVO_API = "https://api.brevo.com/v3/smtp/email";
const TIMEOUT_MS = 15_000;

/** Node port of `manifold.email.adapters.brevo.BrevoTransport`. */
export class BrevoTransport implements EmailTransport {
  constructor(private readonly config: Record<string, unknown>) {}

  validateConfig(config: Record<string, unknown>): string[] {
    return config.api_key ? [] : ["missing_api_key"];
  }

  async send(msg: EmailMessage): Promise<string> {
    const apiKey = String(this.config.api_key);

    // Mirrors Python's `email.utils.parseaddr`, which handles both "Name <addr>" and bare "addr".
    const { displayName, address } = parseAddr(msg.fromAddress ?? "");
    const sender: Record<string, string> = { email: address || msg.fromAddress || "" };
    if (displayName) {
      sender.name = displayName;
    }

    const payload: Record<string, unknown> = {
      sender,
      to: msg.to.map((email) => ({ email })),
      subject: msg.subject,
      htmlContent: msg.htmlBody,
    };
    if (msg.textBody !== undefined && msg.textBody !== null) {
      payload.textContent = msg.textBody;
    }
    if (msg.replyTo !== undefined && msg.replyTo !== null) {
      payload.replyTo = { email: msg.replyTo };
    }

    const response = await fetch(BREVO_API, {
      method: "POST",
      body: JSON.stringify(payload),
      headers: {
        "api-key": apiKey,
        accept: "application/json",
        "content-type": "application/json",
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Brevo send failed: ${response.status}`);
    }
    const body = (await response.json()) as Record<string, unknown>;
    return String(body.messageId ?? "");
  }

  /**
   * NOTE (ported verbatim, see Python source comment): Brevo's official docs (as of 2026-06-01)
   * do not publish a cryptographic webhook-signing scheme -- they recommend IP allowlisting
   * instead. This assumes HMAC-SHA256 hex of the raw body under header
   * `X-Brevo-Webhook-Signature`, matching the Python transport's own best-known-candidate
   * assumption; update both if Brevo ever publishes an official scheme.
   */
  async verifyWebhook(headers: Record<string, string>, body: Buffer): Promise<boolean> {
    try {
      const secret = this.config.webhook_secret ? String(this.config.webhook_secret) : undefined;
      if (!secret) {
        return false;
      }
      const normalized = normalizeHeaders(headers);
      const provided = normalized["x-brevo-webhook-signature"] ?? "";
      if (!provided) {
        return false;
      }
      const expected = createHmac("sha256", secret).update(body).digest("hex");
      return safeCompare(provided, expected);
    } catch {
      return false;
    }
  }

  parseWebhook(payload: Record<string, unknown>): SuppressionEvent[] {
    const event = String(payload.event ?? "");
    const address = String(payload.email ?? "");
    if (event === "hard_bounce") {
      return [{ address, reason: "bounce", provider: "brevo" }];
    }
    if (event === "spam") {
      return [{ address, reason: "complaint", provider: "brevo" }];
    }
    return [];
  }
}

function parseAddr(value: string): { displayName: string; address: string } {
  const match = value.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
  if (match) {
    return { displayName: match[1].trim(), address: match[2].trim() };
  }
  return { displayName: "", address: value.trim() };
}
