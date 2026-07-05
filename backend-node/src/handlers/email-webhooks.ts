/**
 * Phase F1 -- HTTP handler layer for the `email-webhooks` resource group (1 operation:
 * `ingestEmailWebhook`), a port of `api/email_webhooks.py`. This route is on F0's PUBLIC-route
 * allowlist (`middleware/auth.ts::PUBLIC_ROUTES` -- `POST /api/v1/email/webhooks/{provider}` is
 * exactly the 4th of the 5 entries), so F0's auth middleware never runs for it -- per the shared
 * conventions, this handler forks its OWN `EntityManager` via `deps.forkEm()` rather than reading
 * `req.authEm` (which is `undefined` here).
 *
 * INTEGRATION NOTE (post-cluster-build follow-up, not this file's original author): the first pass
 * of this handler carried a local `EmailWebhookVerifier`/`EmailWebhookEventParser` seam with a
 * permissive always-accept default, because `src/email/` (owned by a concurrent Phase F2.3 agent)
 * did not exist yet when that pass was written. It has since landed a COMPLETE, tested transport
 * registry (`email/factory.ts::getTransport`) and a full ingestion service
 * (`email/webhook-ingest.ts::ingestEmailWebhookEvent` -- real per-provider signature verification,
 * suppression idempotency per golden case 20, already covered by `test/email/webhook-ingest.test.ts`
 * + `test/email/{ses-webhook,webhook-verification}.test.ts`). This handler now delegates to that
 * real service instead of the superseded seam -- `handlers/email-webhook-verifier.ts` (the old seam)
 * has been deleted as dead code, not left as an unused alternate path.
 *
 * Signature verification needs the exact request bytes, not the re-serialized parsed JSON object --
 * `app.ts`'s `express.json({verify})` hook captures that as `req.rawBody`.
 */
import type { RequestHandler } from "express";

import { ingestEmailWebhookEvent } from "../email/webhook-ingest.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

function normalizeHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      out[key] = value;
    } else if (Array.isArray(value)) {
      out[key] = value.join(", ");
    }
  }
  return out;
}

export function createEmailWebhooksHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { forkEm, secretKey } = deps;

  const ingestEmailWebhook: RequestHandler = (req, res, next) => {
    void (async () => {
      const provider = String(req.params.provider);
      const em = forkEm();
      const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), "utf8");

      const result = await ingestEmailWebhookEvent({
        em,
        provider,
        headers: normalizeHeaders(req.headers),
        rawBody,
        secretKey,
      });

      res.status(result.status).end();
    })().catch(next);
  };

  return {
    routes: [route("post", "/api/v1/email/webhooks/:provider", ingestEmailWebhook)],
  };
}
