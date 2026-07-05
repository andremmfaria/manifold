import type { EmailTransport, SuppressionEvent } from "../base.js";
import type { EmailMessage } from "../message.js";
import { normalizeHeaders, safeCompare } from "./_util.js";

const POSTMARK_API = "https://api.postmarkapp.com/email";
const TIMEOUT_MS = 15_000;

/** Node port of `manifold.email.adapters.postmark.PostmarkTransport`. Postmark's webhook
 *  "signature" is a shared static token compared verbatim (not an HMAC over the body) --
 *  ported exactly as the Python source has it, not "upgraded" to an HMAC scheme Postmark doesn't
 *  actually implement. */
export class PostmarkTransport implements EmailTransport {
  constructor(private readonly config: Record<string, unknown>) {}

  validateConfig(config: Record<string, unknown>): string[] {
    return config.api_key ? [] : ["missing_api_key"];
  }

  async send(msg: EmailMessage): Promise<string> {
    const apiKey = String(this.config.api_key);
    const body: Record<string, unknown> = {
      From: msg.fromAddress,
      To: msg.to.join(", "),
      Subject: msg.subject,
      HtmlBody: msg.htmlBody,
      MessageStream: "outbound",
    };
    if (msg.textBody !== undefined && msg.textBody !== null) {
      body.TextBody = msg.textBody;
    }
    if (msg.replyTo !== undefined && msg.replyTo !== null) {
      body.ReplyTo = msg.replyTo;
    }

    const response = await fetch(POSTMARK_API, {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        "X-Postmark-Server-Token": apiKey,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Postmark send failed: ${response.status}`);
    }
    const json = (await response.json()) as Record<string, unknown>;
    return String(json.MessageID ?? "");
  }

  async verifyWebhook(headers: Record<string, string>, _body: Buffer): Promise<boolean> {
    try {
      const webhookToken = this.config.webhook_token
        ? String(this.config.webhook_token)
        : undefined;
      if (!webhookToken) {
        return false;
      }
      const normalized = normalizeHeaders(headers);
      const provided = normalized["x-postmark-signature"] ?? "";
      return safeCompare(provided, webhookToken);
    } catch {
      return false;
    }
  }

  parseWebhook(payload: Record<string, unknown>): SuppressionEvent[] {
    const recordType = payload.RecordType;
    const address = String(payload.Email ?? "");
    if (recordType === "Bounce") {
      return [{ address, reason: "bounce", provider: "postmark" }];
    }
    if (recordType === "SpamComplaint") {
      return [{ address, reason: "complaint", provider: "postmark" }];
    }
    return [];
  }
}
