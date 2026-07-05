/**
 * Phase F1 -- HTTP handler layer for the `session-settings` resource group (2 operations:
 * `getSessionSettings`/`updateSessionSettings`), a port of `api/session_settings.py`. Both ops are
 * superadmin-gated (matches Python's `Depends(require_superadmin)` on both routes).
 *
 * Wraps the `InstanceSessionSettings` singleton row (`id="default"`) directly -- reuses
 * `auth/session-settings.ts::DEFAULT_IDLE_TTL_SECONDS` for the no-row-yet fallback constant (same
 * value F0's auth middleware falls back to), but does its own read/upsert here since GET/PUT need
 * the full row (`updated_at` included), not just the bare ttl number `getIdleTtlSeconds` returns.
 *
 * NOTE (flagged, not applied): none of `InstanceSessionSettings`'s columns
 * (`entities/instance.ts`) use `EncryptedTextType`/`EncryptedJSONType` -- `idle_ttl_seconds` is a
 * plain integer. Unlike `email-settings`/`email-webhooks`, there is nothing here for
 * `withMasterDek` to actually decrypt/encrypt, so this handler does not open a master-DEK context
 * (doing so would be a no-op wrapper adding indirection with zero behavioral effect on this
 * particular entity).
 */
import type { RequestHandler } from "express";

import { requireSuperadmin } from "../middleware/auth.js";
import { DEFAULT_IDLE_TTL_SECONDS } from "../auth/session-settings.js";
import { InstanceSessionSettings } from "../entities/instance.js";
import type { HandlerDeps, HandlerRoute } from "./route-types.js";
import { route } from "./route-types.js";

function serialize(row: InstanceSessionSettings | null) {
  if (row === null) {
    return { idle_ttl_seconds: DEFAULT_IDLE_TTL_SECONDS, updated_at: undefined };
  }
  return { idle_ttl_seconds: row.idleTtlSeconds, updated_at: row.updatedAt.toISOString() };
}

export function createSessionSettingsHandlers(_deps: HandlerDeps): { routes: HandlerRoute[] } {
  const getSessionSettings: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const row = await em.findOne(InstanceSessionSettings, { id: "default" });
      res.status(200).json(serialize(row));
    })().catch(next);
  };

  const updateSessionSettings: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const body = req.body as { idle_ttl_seconds: number };
      let row = await em.findOne(InstanceSessionSettings, { id: "default" });
      if (row === null) {
        row = em.create(InstanceSessionSettings, {
          id: "default",
          idleTtlSeconds: body.idle_ttl_seconds,
        });
      } else {
        row.idleTtlSeconds = body.idle_ttl_seconds;
      }
      await em.flush();
      res.status(200).json(serialize(row));
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/session-settings", requireSuperadmin, getSessionSettings),
      route("put", "/api/v1/session-settings", requireSuperadmin, updateSessionSettings),
    ],
  };
}
