import { createHmac } from "node:crypto";

import type { EmailTransport, SuppressionEvent } from "../base.js";
import type { EmailMessage } from "../message.js";
import { safeCompare } from "./_util.js";

const TIMEOUT_MS = 15_000;
const BASE_URL: Record<string, string> = {
  us: "https://api.mailgun.net",
  eu: "https://api.eu.mailgun.net",
};

/** Node port of `manifold.email.adapters.mailgun.MailgunTransport`. Mailgun's webhook signature
 *  lives inside the JSON body (`signature.{timestamp,token,signature}`), not in a header. */
export class MailgunTransport implements EmailTransport {
  constructor(private readonly config: Record<string, unknown>) {}

  validateConfig(config: Record<string, unknown>): string[] {
    const errors: string[] = [];
    if (!config.api_key) errors.push("missing_api_key");
    if (!config.domain) errors.push("missing_domain");
    if (!config.region) errors.push("missing_region");
    return errors;
  }

  async send(msg: EmailMessage): Promise<string> {
    const apiKey = String(this.config.api_key);
    const domain = String(this.config.domain);
    const region = String(this.config.region ?? "us");
    const baseUrl = BASE_URL[region] ?? BASE_URL.us;
    const url = `${baseUrl}/v3/${domain}/messages`;

    const form = new URLSearchParams();
    if (msg.fromAddress) form.set("from", msg.fromAddress);
    for (const to of msg.to) form.append("to", to);
    form.set("subject", msg.subject);
    form.set("html", msg.htmlBody);
    if (msg.textBody !== undefined && msg.textBody !== null) form.set("text", msg.textBody);
    if (msg.replyTo !== undefined && msg.replyTo !== null) form.set("h:Reply-To", msg.replyTo);

    const response = await fetch(url, {
      method: "POST",
      body: form,
      headers: { Authorization: `Basic ${Buffer.from(`api:${apiKey}`).toString("base64")}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Mailgun send failed: ${response.status}`);
    }
    const body = (await response.json()) as Record<string, unknown>;
    return String(body.id ?? "");
  }

  async verifyWebhook(_headers: Record<string, string>, body: Buffer): Promise<boolean> {
    try {
      const signingKey = this.config.webhook_signing_key
        ? String(this.config.webhook_signing_key)
        : undefined;
      if (!signingKey) {
        return false;
      }
      const payload = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
      const sigObj = payload.signature as Record<string, unknown>;
      const timestamp = String(sigObj.timestamp);
      const token = String(sigObj.token);
      const signature = String(sigObj.signature);

      const digest = createHmac("sha256", signingKey).update(`${timestamp}${token}`).digest("hex");
      return safeCompare(digest, signature);
    } catch {
      return false;
    }
  }

  parseWebhook(payload: Record<string, unknown>): SuppressionEvent[] {
    // Support both the modern `event-data` envelope and the flat shape.
    const eventData = (payload["event-data"] as Record<string, unknown>) ?? payload;
    const event = String(eventData.event ?? "");
    const severity = String(eventData.severity ?? "");
    const address = String(eventData.recipient ?? "");
    if (!address) {
      return [];
    }

    let reason: "bounce" | "complaint";
    if (event === "failed" && severity === "permanent") {
      reason = "bounce";
    } else if (event === "complained") {
      reason = "complaint";
    } else {
      return [];
    }
    return [{ address, reason, provider: "mailgun" }];
  }
}
