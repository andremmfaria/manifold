import type { EmailMessage } from "./message.js";

/** Node port of `manifold.email.base.SuppressionEvent`. */
export interface SuppressionEvent {
  address: string;
  reason: "bounce" | "complaint";
  provider: string;
}

/**
 * Node port of `manifold.email.base.EmailTransport` (a `runtime_checkable Protocol` in Python).
 * `verifyWebhook` stays synchronous everywhere except SES (whose Python counterpart bridges an
 * async cert-fetch into a sync call via a thread-pool hack, `_run_sync`) -- this port's SES
 * transport is simply `async verifyWebhook`, since Node has no sync/async Protocol constraint to
 * work around in the first place; the interface below is intentionally `Promise<boolean>` for
 * every implementation so callers don't need to special-case one transport.
 */
export interface EmailTransport {
  send(msg: EmailMessage): Promise<string>;
  validateConfig(config: Record<string, unknown>): string[];
  verifyWebhook(headers: Record<string, string>, body: Buffer): Promise<boolean>;
  parseWebhook(payload: Record<string, unknown>): SuppressionEvent[];
}
