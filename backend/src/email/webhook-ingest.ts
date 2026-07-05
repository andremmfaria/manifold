import { createHmac } from "node:crypto";

import type { EntityManager } from "@mikro-orm/core";

import { withMasterDek } from "../auth/dek.js";
import { dekMasterKey } from "../crypto/encryption.js";
import {
  EmailSuppression,
  EmailWebhookEvent,
  InstanceEmailSettings,
} from "../entities/instance.js";
import { getTransport } from "./factory.js";

/**
 * Port of `manifold.api.email_webhooks::ingest_email_webhook`'s business logic, exposed as a
 * plain service function -- the seam for the concurrent handler-layer agent's
 * `POST /email/webhooks/{provider}` route (already on the F0 public-route allowlist, since
 * inbound webhook calls carry no user session). Returns an HTTP status the handler maps straight
 * through: 404 unknown provider, 401 signature verification failed, 400 malformed JSON body, 200
 * otherwise (matching Python's bare `Response(status_code=...)` returns exactly).
 *
 * Idempotency (golden case 20): the address-HMAC lookup + insert-if-absent below is the
 * suppress-on-send / suppression-idempotency guarantee -- re-delivering the same bounce/complaint
 * webhook (providers routinely retry) never creates a second `EmailSuppression` row for the same
 * address.
 */
export interface IngestEmailWebhookParams {
  em: EntityManager;
  provider: string;
  headers: Record<string, string>;
  rawBody: Buffer;
  secretKey: string;
}

export interface IngestEmailWebhookResult {
  status: 200 | 400 | 401 | 404;
}

export async function ingestEmailWebhookEvent(
  params: IngestEmailWebhookParams,
): Promise<IngestEmailWebhookResult> {
  const { em, provider, headers, rawBody, secretKey } = params;

  const config = await withMasterDek(secretKey, async () => {
    const row = await em.findOne(InstanceEmailSettings, { id: "default" });
    return row !== null ? ((row.config as Record<string, unknown>) ?? {}) : {};
  });

  let transport;
  try {
    transport = getTransport(provider, config);
  } catch {
    return { status: 404 };
  }

  const verified = await transport.verifyWebhook(headers, rawBody);
  if (!verified) {
    return { status: 401 };
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return { status: 400 };
  }

  const events = transport.parseWebhook(payload);

  await withMasterDek(secretKey, async () => {
    const masterKey = dekMasterKey(secretKey);
    for (const event of events) {
      const addr = event.address.trim().toLowerCase();
      const digest = createHmac("sha256", masterKey).update(addr, "utf8").digest();
      const existing = await em.findOne(EmailSuppression, { addressHmac: digest });
      if (existing === null) {
        em.create(EmailSuppression, {
          addressHmac: digest,
          reason: event.reason,
          source: provider,
        });
      }
    }

    const eventType = String(payload.Type ?? payload.event ?? payload.type ?? "unknown");
    em.create(EmailWebhookEvent, { provider, eventType, raw: payload });
    await em.flush();
  });

  return { status: 200 };
}
