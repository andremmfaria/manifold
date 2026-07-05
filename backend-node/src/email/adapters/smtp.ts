import nodemailer from "nodemailer";

import type { EmailTransport, SuppressionEvent } from "../base.js";
import type { EmailMessage } from "../message.js";

/**
 * Node port of `manifold.email.adapters.smtp.SMTPTransport`. Uses `nodemailer` in place of
 * `aiosmtplib` -- both are plain RFC 5321/2822 SMTP clients; nodemailer is the de facto Node
 * equivalent and needs no extra MIME hand-rolling (Python builds `MIMEMultipart` itself,
 * nodemailer's `sendMail` does the multipart/alternative construction internally when both `text`
 * and `html` are supplied, so no behavior is lost, only the mechanism differs).
 */
export class SMTPTransport implements EmailTransport {
  constructor(private readonly config: Record<string, unknown>) {}

  validateConfig(config: Record<string, unknown>): string[] {
    const errors: string[] = [];
    for (const key of ["host", "port"]) {
      if (!config[key]) {
        errors.push(`missing_${key}`);
      }
    }
    return errors;
  }

  async send(msg: EmailMessage): Promise<string> {
    const cfg = this.config;
    const host = String(cfg.host);
    const port = Number(cfg.port);
    const useTls = cfg.use_tls === undefined ? true : Boolean(cfg.use_tls);
    const useStartTls = Boolean(cfg.use_starttls ?? false);
    const username = cfg.username ? String(cfg.username) : undefined;
    const password = cfg.password ? String(cfg.password) : undefined;

    const transport = nodemailer.createTransport({
      host,
      port,
      // Python distinguishes implicit TLS (`use_tls`, typically port 465) from STARTTLS
      // (`use_starttls`, typically port 587) as two independent booleans passed straight to
      // aiosmtplib -- nodemailer's `secure` option is the implicit-TLS equivalent; `requireTLS`
      // is the STARTTLS-upgrade equivalent.
      secure: useTls && !useStartTls,
      requireTLS: useStartTls,
      auth: username ? { user: username, pass: password } : undefined,
    });

    const info = await transport.sendMail({
      from: msg.fromAddress ?? undefined,
      to: msg.to.join(", "),
      subject: msg.subject,
      text: msg.textBody ?? undefined,
      html: msg.htmlBody,
      replyTo: msg.replyTo ?? undefined,
    });
    return info.messageId ?? "";
  }

  async verifyWebhook(): Promise<boolean> {
    return false;
  }

  parseWebhook(): SuppressionEvent[] {
    return [];
  }
}
