import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

/** Raw provider webhook payload — shape varies per email provider (SES/Brevo/Mailgun/Postmark/
 * Resend), so this is intentionally untyped JSON rather than a per-provider union. Python reads
 * the raw request body for signature verification before parsing it as JSON. */
alias EmailWebhookPayload = Record<unknown>;
