import { timingSafeEqual } from "node:crypto";

/** Case-insensitive header lookup helper shared by every HTTP-based transport's
 *  `verifyWebhook` (Brevo/Mailgun/Postmark/Resend all normalize header keys to lower-case before
 *  reading their signature header, matching each Python transport's own `{k.lower(): v ...}`). */
export function normalizeHeaders(headers: Record<string, string>): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    normalized[key.toLowerCase()] = value;
  }
  return normalized;
}

/** Constant-time string comparison, matching Python's `hmac.compare_digest` semantics: mismatched
 *  lengths return `false` immediately (length itself isn't secret) rather than throwing. */
export function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}
