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
 *
 * Phase I.8 (plan §9 item 8) added the 5 `password_*`/`lockout_*` fields -- optional on the
 * existing PUT (unlike `idle_ttl_seconds`, which stays required to avoid changing the existing
 * frontend's idle-timeout-only save call), config values only, not yet enforced anywhere (see
 * the entity's own doc comment).
 */
import type { RequestHandler } from "express";

import { requireSuperadmin } from "../middleware/auth.js";
import { DEFAULT_IDLE_TTL_SECONDS } from "../auth/session-settings.js";
import { InstanceSessionSettings } from "../entities/instance.js";
import type { HandlerDeps, HandlerRoute } from "./route-types.js";
import { route } from "./route-types.js";

const PASSWORD_POLICY_DEFAULTS = {
  password_min_length: 8,
  password_require_uppercase: false,
  password_require_number: false,
  lockout_threshold: 0,
  lockout_duration_minutes: 15,
} as const;

function serialize(row: InstanceSessionSettings | null) {
  if (row === null) {
    return {
      idle_ttl_seconds: DEFAULT_IDLE_TTL_SECONDS,
      ...PASSWORD_POLICY_DEFAULTS,
      updated_at: undefined,
    };
  }
  return {
    idle_ttl_seconds: row.idleTtlSeconds,
    password_min_length: row.passwordMinLength,
    password_require_uppercase: row.passwordRequireUppercase,
    password_require_number: row.passwordRequireNumber,
    lockout_threshold: row.lockoutThreshold,
    lockout_duration_minutes: row.lockoutDurationMinutes,
    updated_at: row.updatedAt.toISOString(),
  };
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
      const body = req.body as {
        idle_ttl_seconds: number;
        password_min_length?: number;
        password_require_uppercase?: boolean;
        password_require_number?: boolean;
        lockout_threshold?: number;
        lockout_duration_minutes?: number;
      };
      let row = await em.findOne(InstanceSessionSettings, { id: "default" });
      if (row === null) {
        row = em.create(InstanceSessionSettings, {
          id: "default",
          idleTtlSeconds: body.idle_ttl_seconds,
          passwordMinLength: body.password_min_length ?? PASSWORD_POLICY_DEFAULTS.password_min_length,
          passwordRequireUppercase:
            body.password_require_uppercase ?? PASSWORD_POLICY_DEFAULTS.password_require_uppercase,
          passwordRequireNumber:
            body.password_require_number ?? PASSWORD_POLICY_DEFAULTS.password_require_number,
          lockoutThreshold: body.lockout_threshold ?? PASSWORD_POLICY_DEFAULTS.lockout_threshold,
          lockoutDurationMinutes:
            body.lockout_duration_minutes ?? PASSWORD_POLICY_DEFAULTS.lockout_duration_minutes,
        });
      } else {
        row.idleTtlSeconds = body.idle_ttl_seconds;
        if (body.password_min_length !== undefined) row.passwordMinLength = body.password_min_length;
        if (body.password_require_uppercase !== undefined)
          row.passwordRequireUppercase = body.password_require_uppercase;
        if (body.password_require_number !== undefined)
          row.passwordRequireNumber = body.password_require_number;
        if (body.lockout_threshold !== undefined) row.lockoutThreshold = body.lockout_threshold;
        if (body.lockout_duration_minutes !== undefined)
          row.lockoutDurationMinutes = body.lockout_duration_minutes;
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
