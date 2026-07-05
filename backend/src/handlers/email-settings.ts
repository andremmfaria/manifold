/**
 * Phase F1 -- HTTP handler layer for the `email-settings` resource group (6 operations), a port of
 * `api/email_settings.py`. All 6 ops are superadmin-gated (matches Python's
 * `Depends(require_superadmin)` on every route in that module). `InstanceEmailSettings.config`/
 * `fromAddress`/`fromName` are `EncryptedJSONType`/`EncryptedTextType` (`entities/instance.ts`) --
 * every read/write of that row (and, for structural parity with the Python source which wraps
 * every one of this module's handlers the same way, every `EmailSuppression` read/write too) runs
 * inside `withMasterDek(secretKey, ...)`, never this handler's own ad hoc DEK context.
 *
 * INTEGRATION NOTE (post-cluster-build follow-up): the first pass of this handler persisted
 * `updateEmailSettings`'s merged config UNVALIDATED and `testEmailSettings` via a not-implemented
 * `EmailTestSender` seam, because `email/factory.ts` (owned by a concurrent Phase F2.3 agent) did
 * not exist yet. It has since landed a complete, tested transport registry (`getTransport`, 6
 * adapters, each with a real `validateConfig`/`send`) -- this handler now calls `getTransport`
 * directly for both operations; the local `EmailTestSender` seam has been removed as superseded.
 */
import { createHmac } from "node:crypto";
import type { RequestHandler } from "express";

import { requireSuperadmin } from "../middleware/auth.js";
import { withMasterDek } from "../auth/dek.js";
import { OutOfScopeError } from "../auth/errors.js";
import { dekMasterKey } from "../crypto/encryption.js";
import { getTransport } from "../email/factory.js";
import { EmailSuppression, InstanceEmailSettings } from "../entities/instance.js";
import type { HandlerDeps, HandlerRoute } from "./route-types.js";
import { route } from "./route-types.js";

const MASK = "********";

/** Matches `api/email_settings.py::_SECRET_KEYS` exactly. */
const SECRET_KEYS = new Set([
  "api_key",
  "password",
  "secret_access_key",
  "webhook_secret",
  "webhook_signing_key",
  "webhook_token",
]);

/** Matches `config.py` SMTP defaults, used by the env-bootstrap response / test-send fallback. */
const SMTP_HOST = process.env.SMTP_HOST ?? "";
const SMTP_PORT = Number(process.env.SMTP_PORT ?? 587);
const SMTP_USE_TLS = (process.env.SMTP_USE_TLS ?? "true").toLowerCase() !== "false";
const SMTP_USER = process.env.SMTP_USER ?? "";
const SMTP_PASSWORD = process.env.SMTP_PASSWORD ?? "";
const SMTP_FROM_ADDRESS = process.env.SMTP_FROM_ADDRESS ?? "";

/** Sends a real test email via `email/factory.ts::getTransport`, normalizing any thrown transport
 *  error into the same `{ok,messageId?,error?}` shape `testEmailSettings` reports at the wire. */
async function sendTestEmail(input: {
  provider: string;
  config: Record<string, unknown>;
  fromAddress: string | null;
  toAddress: string;
}): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  try {
    const transport = getTransport(input.provider, input.config);
    const messageId = await transport.send({
      to: [input.toAddress],
      subject: "Manifold test email",
      htmlBody: "<p>This is a test email from Manifold.</p>",
      textBody: "This is a test email from Manifold.",
      fromAddress: input.fromAddress,
    });
    return { ok: true, messageId };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function maskConfig(config: unknown): Record<string, unknown> | null {
  if (config === null || config === undefined || typeof config !== "object") {
    return null;
  }
  const masked: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config as Record<string, unknown>)) {
    masked[k] = SECRET_KEYS.has(k) ? (v ? MASK : null) : v;
  }
  return masked;
}

function serializeSettings(row: InstanceEmailSettings) {
  return {
    provider: row.provider,
    config: maskConfig(row.config),
    from_address: row.fromAddress ?? undefined,
    from_name: row.fromName ?? undefined,
    is_configured: row.isConfigured,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

/** Port of `_env_bootstrap_response` -- synthesized when no DB row exists yet. */
function envBootstrapResponse() {
  return {
    provider: "smtp",
    config: {
      host: SMTP_HOST,
      port: SMTP_PORT,
      use_tls: SMTP_USE_TLS,
      username: SMTP_USER,
      password: SMTP_PASSWORD ? MASK : null,
    },
    from_address: SMTP_FROM_ADDRESS || undefined,
    from_name: undefined,
    is_configured: false,
    created_at: undefined,
    updated_at: undefined,
  };
}

function serializeSuppression(row: EmailSuppression) {
  return {
    id: row.id,
    address_hmac: row.addressHmac.toString("hex"),
    reason: row.reason,
    source: row.source,
    created_at: row.createdAt.toISOString(),
  };
}

export function createEmailSettingsHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { secretKey } = deps;

  const getEmailSettings: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const body = await withMasterDek(secretKey, async () => {
        const row = await em.findOne(InstanceEmailSettings, { id: "default" });
        return row === null ? envBootstrapResponse() : serializeSettings(row);
      });
      res.status(200).json(body);
    })().catch(next);
  };

  const updateEmailSettings: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const payload = req.body as {
        provider: string;
        config: Record<string, unknown>;
        from_address?: string;
        from_name?: string;
      };
      const outcome = await withMasterDek(secretKey, async () => {
        let row = await em.findOne(InstanceEmailSettings, { id: "default" });
        const existingConfig = (row?.config as Record<string, unknown> | undefined) ?? {};

        const mergedConfig: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(payload.config)) {
          if (SECRET_KEYS.has(k) && (v === "" || v === null || v === undefined || v === MASK)) {
            if (k in existingConfig) {
              mergedConfig[k] = existingConfig[k];
            }
          } else {
            mergedConfig[k] = v;
          }
        }

        let validationErrors: string[];
        try {
          validationErrors = getTransport(payload.provider, mergedConfig).validateConfig(
            mergedConfig,
          );
        } catch (err) {
          validationErrors = [err instanceof Error ? err.message : "unknown_provider"];
        }
        if (validationErrors.length > 0) {
          return { ok: false as const, fields: validationErrors };
        }

        if (row === null) {
          row = em.create(InstanceEmailSettings, {
            id: "default",
            provider: payload.provider,
            config: mergedConfig,
            fromAddress: payload.from_address ?? null,
            fromName: payload.from_name ?? null,
            isConfigured: true,
          });
        } else {
          row.provider = payload.provider;
          row.config = mergedConfig;
          row.fromAddress = payload.from_address ?? null;
          row.fromName = payload.from_name ?? null;
          row.isConfigured = true;
        }
        await em.flush();
        return { ok: true as const, body: serializeSettings(row) };
      });
      if (!outcome.ok) {
        res.status(422).json({ detail: { error: "invalid_config", fields: outcome.fields } });
        return;
      }
      res.status(200).json(outcome.body);
    })().catch(next);
  };

  const testEmailSettings: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const payload = req.body as { to_address: string };
      const result = await withMasterDek(secretKey, async () => {
        const row = await em.findOne(InstanceEmailSettings, { id: "default" });
        let provider: string;
        let realConfig: Record<string, unknown>;
        let fromAddress: string | null;
        if (row !== null) {
          provider = row.provider;
          realConfig = (row.config as Record<string, unknown> | undefined) ?? {};
          fromAddress = (row.fromAddress ?? SMTP_FROM_ADDRESS) || null;
        } else {
          provider = "smtp";
          realConfig = {
            host: SMTP_HOST,
            port: SMTP_PORT,
            use_tls: SMTP_USE_TLS,
            username: SMTP_USER,
            password: SMTP_PASSWORD,
          };
          fromAddress = SMTP_FROM_ADDRESS || null;
        }
        return sendTestEmail({
          provider,
          config: realConfig,
          fromAddress,
          toAddress: payload.to_address,
        });
      });
      res.status(200).json({
        ok: result.ok,
        message_id: result.messageId ?? undefined,
        error: result.error ?? undefined,
      });
    })().catch(next);
  };

  const listEmailSuppressions: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const page = Math.max(1, Number(req.query.page ?? 1));
      const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size ?? 50)));
      const body = await withMasterDek(secretKey, async () => {
        const [rows, total] = await em.findAndCount(
          EmailSuppression,
          {},
          { orderBy: { createdAt: "desc" }, offset: (page - 1) * pageSize, limit: pageSize },
        );
        return {
          items: rows.map(serializeSuppression),
          total,
          page,
          page_size: pageSize,
        };
      });
      res.status(200).json(body);
    })().catch(next);
  };

  const createEmailSuppression: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const payload = req.body as { address: string; reason?: string };
      const body = await withMasterDek(secretKey, async () => {
        const normalized = payload.address.trim().toLowerCase();
        const digest = createHmac("sha256", dekMasterKey(secretKey)).update(normalized).digest();
        let row = await em.findOne(EmailSuppression, { addressHmac: digest });
        if (row === null) {
          row = em.create(EmailSuppression, {
            addressHmac: digest,
            reason: payload.reason || "manual",
            source: "superadmin",
          });
          await em.flush();
        }
        return serializeSuppression(row);
      });
      res.status(200).json(body);
    })().catch(next);
  };

  const deleteEmailSuppression: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      await withMasterDek(secretKey, async () => {
        const row = await em.findOne(EmailSuppression, { id: String(req.params.suppression_id) });
        if (row === null) {
          throw new OutOfScopeError();
        }
        em.remove(row);
        await em.flush();
      });
      res.status(204).end();
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/email-settings", requireSuperadmin, getEmailSettings),
      route("put", "/api/v1/email-settings", requireSuperadmin, updateEmailSettings),
      route("post", "/api/v1/email-settings/test", requireSuperadmin, testEmailSettings),
      route("get", "/api/v1/email-settings/suppressions", requireSuperadmin, listEmailSuppressions),
      route(
        "post",
        "/api/v1/email-settings/suppressions",
        requireSuperadmin,
        createEmailSuppression,
      ),
      route(
        "delete",
        "/api/v1/email-settings/suppressions/:suppression_id",
        requireSuperadmin,
        deleteEmailSuppression,
      ),
    ],
  };
}
