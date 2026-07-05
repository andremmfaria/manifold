/**
 * Phase F1 -- HTTP handler layer for the `settings` resource group (1 operation: `getSettings`),
 * a port of `api/settings.py`.
 *
 * GROUND-TRUTH CHECK (per this task's brief -- "verify against settings.py, don't assume"):
 * `get_settings` in Python depends on plain `get_current_user`, NOT `require_superadmin` -- these
 * are non-secret operational config values (cron strings, log level, token TTLs) any authenticated
 * user can read (the FE settings screen shows them read-only to non-admins too). No superadmin
 * gate is applied here; F0's auth middleware (already mounted ahead of every handler module) is
 * sufficient -- reaching this handler at all already implies an authenticated, non-must-change-
 * password user.
 */
import type { RequestHandler } from "express";

import type { HandlerDeps, HandlerRoute } from "./route-types.js";
import { route } from "./route-types.js";

/** Matches `config.py` defaults exactly. */
const APP_ENV = process.env.APP_ENV ?? "production";
const SYNC_CRON = process.env.SYNC_CRON ?? "*/5 * * * *";
const ALARM_EVAL_CRON = process.env.ALARM_EVAL_CRON ?? "*/5 * * * *";
const RECURRENCE_DETECT_CRON = process.env.RECURRENCE_DETECT_CRON ?? "0 3 * * *";
const CLEANUP_CRON = process.env.CLEANUP_CRON ?? "0 4 * * *";
const LOG_LEVEL = process.env.LOG_LEVEL ?? "INFO";
const ACCESS_TOKEN_EXPIRE_MINUTES = Number(process.env.ACCESS_TOKEN_EXPIRE_MINUTES ?? 15);
const REFRESH_TOKEN_EXPIRE_DAYS = Number(process.env.REFRESH_TOKEN_EXPIRE_DAYS ?? 7);

export function createSettingsHandlers(_deps: HandlerDeps): { routes: HandlerRoute[] } {
  const getSettings: RequestHandler = (_req, res) => {
    res.status(200).json({
      app_env: APP_ENV,
      sync_cron: SYNC_CRON,
      alarm_eval_cron: ALARM_EVAL_CRON,
      recurrence_detect_cron: RECURRENCE_DETECT_CRON,
      cleanup_cron: CLEANUP_CRON,
      log_level: LOG_LEVEL,
      access_token_expire_minutes: ACCESS_TOKEN_EXPIRE_MINUTES,
      refresh_token_expire_days: REFRESH_TOKEN_EXPIRE_DAYS,
    });
  };

  return {
    routes: [route("get", "/api/v1/settings", getSettings)],
  };
}
