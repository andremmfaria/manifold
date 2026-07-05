import type { EmailTransport } from "./base.js";
import { BrevoTransport } from "./adapters/brevo.js";
import { MailgunTransport } from "./adapters/mailgun.js";
import { PostmarkTransport } from "./adapters/postmark.js";
import { ResendTransport } from "./adapters/resend.js";
import { SESTransport } from "./adapters/ses.js";
import { SMTPTransport } from "./adapters/smtp.js";

/**
 * Node port of `manifold.email.factory.get_transport`. No deferred/lazy imports needed here (all
 * six adapter modules are cheap to load -- none does Python's aiobotocore-style import-time event
 * loop work), so this is a plain switch rather than Python's per-branch `import` statement.
 */
export function getTransport(provider: string, config: Record<string, unknown>): EmailTransport {
  switch (provider) {
    case "smtp":
      return new SMTPTransport(config);
    case "ses":
      return new SESTransport(config);
    case "resend":
      return new ResendTransport(config);
    case "postmark":
      return new PostmarkTransport(config);
    case "mailgun":
      return new MailgunTransport(config);
    case "brevo":
      return new BrevoTransport(config);
    default:
      throw new Error(`unknown provider: ${provider}`);
  }
}
