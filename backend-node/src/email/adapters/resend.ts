import { createHmac } from "node:crypto";

import type { EmailTransport, SuppressionEvent } from "../base.js";
import type { EmailMessage } from "../message.js";
import { normalizeHeaders, safeCompare } from "./_util.js";

const RESEND_API = "https://api.resend.com/emails";
const TIMEOUT_MS = 15_000;

/**
 * Node port of `manifold.email.adapters.resend.ResendTransport`. Webhook verification is the
 * Svix scheme: `whsec_`-prefixed base64 secret, signed payload `"{id}.{timestamp}.{body}"`,
 * HMAC-SHA256, base64-encoded, compared against space-separated `v1,<sig>` tokens in
 * `svix-signature` -- ported field-for-field, this is the security-relevant part.
 */
export class ResendTransport implements EmailTransport {
  constructor(private readonly config: Record<string, unknown>) {}

  validateConfig(config: Record<string, unknown>): string[] {
    return config.api_key ? [] : ["missing_api_key"];
  }

  async send(msg: EmailMessage): Promise<string> {
    const apiKey = String(this.config.api_key);
    const payload: Record<string, unknown> = {
      from: msg.fromAddress,
      to: msg.to,
      subject: msg.subject,
      html: msg.htmlBody,
    };
    if (msg.textBody !== undefined && msg.textBody !== null) {
      payload.text = msg.textBody;
    }
    if (msg.replyTo !== undefined && msg.replyTo !== null) {
      payload.reply_to = msg.replyTo;
    }
    if (msg.tags && msg.tags.length > 0) {
      payload.tags = msg.tags.map((t) => ({ name: "tag", value: t }));
    }

    const response = await fetch(RESEND_API, {
      method: "POST",
      body: JSON.stringify(payload),
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Resend send failed: ${response.status}`);
    }
    const json = (await response.json()) as Record<string, unknown>;
    return String(json.id ?? "");
  }

  async verifyWebhook(headers: Record<string, string>, body: Buffer): Promise<boolean> {
    try {
      const secret = this.config.webhook_secret ? String(this.config.webhook_secret) : undefined;
      if (!secret) {
        return false;
      }
      const normalized = normalizeHeaders(headers);
      const svixId = normalized["svix-id"] ?? "";
      const svixTimestamp = normalized["svix-timestamp"] ?? "";
      const svixSignature = normalized["svix-signature"] ?? "";
      if (!svixId || !svixTimestamp || !svixSignature) {
        return false;
      }

      const rawSecret = secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret;
      const keyBytes = Buffer.from(rawSecret, "base64");

      const signedPayload = `${svixId}.${svixTimestamp}.${body.toString("utf8")}`;
      const digest = createHmac("sha256", keyBytes).update(signedPayload, "utf8").digest();
      const ourSig = digest.toString("base64");

      for (const token of svixSignature.split(" ")) {
        const parts = token.split(",");
        if (parts.length === 2 && safeCompare(parts[1], ourSig)) {
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  parseWebhook(payload: Record<string, unknown>): SuppressionEvent[] {
    const eventType = String(payload.type ?? "");
    if (eventType !== "email.bounced" && eventType !== "email.complained") {
      return [];
    }
    const reason: "bounce" | "complaint" = eventType === "email.bounced" ? "bounce" : "complaint";
    const data = (payload.data as Record<string, unknown>) ?? {};
    const rawTo = data.to;
    const addresses: string[] = typeof rawTo === "string" ? [rawTo] : ((rawTo as string[]) ?? []);
    return addresses.map((address) => ({ address, reason, provider: "resend" }));
  }
}
