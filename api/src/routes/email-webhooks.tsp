import "@typespec/http";
import "@typespec/openapi";
import "../models/email-webhooks.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/email_webhooks.py, mounted at `/api/v1/email`
 * (main.py), so the full path is `/api/v1/email/webhooks/{provider}`. Unauthenticated —
 * verified instead by each provider transport's own webhook signature scheme. Every response
 * is a bare status code with NO body (Python returns `Response(status_code=N)` with nothing
 * else) — 200 on success, 401 on signature failure, 400 on unparseable JSON, 404 for an
 * unknown provider string. */
@tag("EmailWebhooks")
@route("/api/v1/email/webhooks")
interface EmailWebhooks {
  @post
  @route("/{provider}")
  @operationId("ingestEmailWebhook")
  ingestEmailWebhook(@path provider: string, @body body: EmailWebhookPayload):
    | { @statusCode statusCode: 200 }
    | { @statusCode statusCode: 400 }
    | { @statusCode statusCode: 401 }
    | { @statusCode statusCode: 404 };
}
