import { createHmac } from "node:crypto";

import type { EntityManager } from "@mikro-orm/core";

import { withMasterDek } from "../auth/dek.js";
import { dekMasterKey } from "../crypto/encryption.js";
import { EmailSuppression, InstanceEmailSettings } from "../entities/instance.js";
import { User } from "../entities/users.js";
import { getTransport } from "../email/factory.js";
import type { EmailMessage } from "../email/message.js";
import { renderEmailAlarmFiring, renderEmailAlarmResolved } from "./templates.js";
import { AbstractNotifier } from "./types.js";
import type { NotificationPayload, PreparedNotification } from "./types.js";

/**
 * Node port of `manifold.notifiers.email.EmailNotifier`. Python's dispatcher injects `_session`/
 * `_user_id` into the config dict passed to `send()`; this port's `NotifierDispatcher`
 * (`dispatcher.ts`) does the same with `_em`/`_userId`/`_secretKey` -- see that module's own doc
 * comment for why (the dispatcher is the one call site that already has an `EntityManager` and the
 * instance secret key in scope).
 */
export class EmailNotifier extends AbstractNotifier {
  readonly notifierType = "email";

  private renderBody(payload: NotificationPayload): string {
    const vars = {
      alarmId: payload.alarmId,
      alarmName: String(payload.metadata.alarm_name ?? payload.subject),
      alarmExplanation: String(
        payload.explanation ?? payload.metadata.alarm_explanation ?? payload.body,
      ),
      firedAt: payload.metadata.fired_at as string | undefined,
      resolvedAt: payload.metadata.resolved_at as string | undefined,
    };
    if (payload.type === "alarm_firing") return renderEmailAlarmFiring(vars);
    if (payload.type === "alarm_resolved") return renderEmailAlarmResolved(vars);
    return payload.body;
  }

  override prepare(
    payload: NotificationPayload,
    config: Record<string, unknown>,
  ): PreparedNotification {
    const body = this.renderBody(payload);
    return {
      subject: payload.subject,
      body,
      requestPayload: this.buildRequestPayload(payload, config, payload.subject, body),
    };
  }

  override buildRequestPayload(
    payload: NotificationPayload,
    config: Record<string, unknown>,
    subject: string,
    body: string,
  ): Record<string, unknown> {
    // Only routing fields -- no transport secrets, no injected `_em`/`_userId`/`_secretKey`.
    return {
      to_address: config.to_address,
      subject,
      body,
      notification_type: payload.type,
    };
  }

  async send(payload: NotificationPayload, config: Record<string, unknown>): Promise<boolean> {
    const em = config._em as EntityManager | undefined;
    const userId = (config._userId as string | null | undefined) ?? null;
    const secretKey = config._secretKey as string | undefined;
    if (em === undefined || secretKey === undefined) {
      throw new Error("EmailNotifier.send requires _em/_secretKey injected by the dispatcher");
    }

    const toAddress = String(config.to_address);
    const prepared = this.prepare(payload, config);

    const { suppressed, provider, transportConfig, fromAddress, fromName } = await withMasterDek(
      secretKey,
      async () => {
        const addr = toAddress.trim().toLowerCase();
        const masterKey = dekMasterKey(secretKey);
        const digest = createHmac("sha256", masterKey).update(addr, "utf8").digest();

        const suppression = await em.findOne(EmailSuppression, { addressHmac: digest });
        const row = await em.findOne(InstanceEmailSettings, { id: "default" });

        if (row !== null) {
          return {
            suppressed: suppression !== null,
            provider: row.provider,
            transportConfig: (row.config as Record<string, unknown>) ?? {},
            fromAddress: row.fromAddress || process.env.SMTP_FROM_ADDRESS || null,
            fromName: row.fromName || null,
          };
        }
        return {
          suppressed: suppression !== null,
          provider: "smtp",
          transportConfig: {
            host: process.env.SMTP_HOST ?? "",
            port: Number(process.env.SMTP_PORT ?? 587),
            use_tls: (process.env.SMTP_USE_TLS ?? "true").toLowerCase() !== "false",
            username: process.env.SMTP_USER ?? "",
            password: process.env.SMTP_PASSWORD ?? "",
          },
          fromAddress: process.env.SMTP_FROM_ADDRESS || null,
          fromName: null as string | null,
        };
      },
    );

    if (suppressed) {
      return false;
    }

    const user = userId !== null ? await em.findOne(User, { id: userId }) : null;
    const composedFrom = composeFrom({
      globalFromAddress: fromAddress,
      globalFromName: fromName,
      user,
    });

    const msg: EmailMessage = {
      to: [toAddress],
      subject: prepared.subject,
      htmlBody: prepared.body,
      textBody: prepared.body,
      fromAddress: composedFrom,
      replyTo: null,
    };

    try {
      const transport = getTransport(provider, transportConfig);
      await transport.send(msg);
      return true;
    } catch {
      return false;
    }
  }

  validateConfig(config: Record<string, unknown>): string[] {
    return config.to_address ? [] : ["missing_to_address"];
  }
}

/**
 * Port of `notifiers/email.py::_compose_from`. Builds a `Name <local+tag@domain>` From header:
 * plus-tag derived from the recipient user's username (sanitized to `[A-Za-z0-9._-]`), truncated
 * to RFC 5321's 64-char local-part max; display name preference order first+last > username >
 * email > "User".
 */
function composeFrom(params: {
  globalFromAddress: string | null;
  globalFromName: string | null;
  user: User | null;
}): string | null {
  const { globalFromAddress, globalFromName, user } = params;
  if (!globalFromAddress) {
    return null;
  }

  const at = globalFromAddress.lastIndexOf("@");
  if (at < 0) {
    return globalFromAddress;
  }
  const local = globalFromAddress.slice(0, at);
  const domain = globalFromAddress.slice(at + 1);

  const username = user?.username ?? null;
  const tag = (username ?? "").replace(/[^A-Za-z0-9._-]/g, "");
  const composedLocal = tag ? `${local}+${tag}`.slice(0, 64) : local;
  const composedAddress = `${composedLocal}@${domain}`;

  let displayName: string;
  if (user !== null) {
    const full = `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim();
    if (full) {
      displayName = full;
    } else if (user.username) {
      displayName = user.username;
    } else if (user.email) {
      displayName = user.email;
    } else {
      displayName = "User";
    }
  } else {
    displayName = globalFromName || "User";
  }

  return `${encodeMimeWord(displayName)} <${composedAddress}>`;
}

/** Minimal RFC 2047 encoded-word fallback, matching Python's `email.header.Header(...).encode()`
 *  for the common case (mirrors its own "only encode if non-ASCII" behavior). */
function encodeMimeWord(value: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7F]*$/.test(value)) {
    return value;
  }
  const encoded = Buffer.from(value, "utf8").toString("base64");
  return `=?utf-8?b?${encoded}?=`;
}
