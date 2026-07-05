/**
 * Phase I.3 (plan §9 item 3) -- HTTP handler layer for the net-new `notification-preferences`
 * resource. No Python source to port from. Same get-or-create-on-write shape as
 * `user-preferences.ts` (Phase I.2) and `session-settings.ts`, just with boolean toggles instead
 * of string/currency fields.
 */
import type { RequestHandler } from "express";

import { User } from "../entities/users.js";
import { NotificationPreferences } from "../entities/notification-preferences.js";
import type { HandlerDeps, HandlerRoute } from "./route-types.js";
import { route } from "./route-types.js";

const DEFAULTS = {
  alarm_fires: true,
  large_transaction: true,
  sync_failures: true,
  weekly_summary: false,
  security_alerts: true,
} as const;

function serialize(row: NotificationPreferences | null) {
  if (row === null) {
    return { ...DEFAULTS, updated_at: undefined };
  }
  return {
    alarm_fires: row.alarmFires,
    large_transaction: row.largeTransaction,
    sync_failures: row.syncFailures,
    weekly_summary: row.weeklySummary,
    security_alerts: row.securityAlerts,
    updated_at: row.updatedAt.toISOString(),
  };
}

export function createNotificationPreferencesHandlers(_deps: HandlerDeps): {
  routes: HandlerRoute[];
} {
  const getNotificationPreferences: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const userId = req.authUser!.id;
      const row = await em.findOne(NotificationPreferences, { user: userId });
      res.status(200).json(serialize(row));
    })().catch(next);
  };

  const updateNotificationPreferences: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const userId = req.authUser!.id;
      const body = req.body as {
        alarm_fires?: boolean;
        large_transaction?: boolean;
        sync_failures?: boolean;
        weekly_summary?: boolean;
        security_alerts?: boolean;
      };
      let row = await em.findOne(NotificationPreferences, { user: userId });
      if (row === null) {
        row = em.create(NotificationPreferences, {
          user: em.getReference(User, userId),
          alarmFires: body.alarm_fires ?? DEFAULTS.alarm_fires,
          largeTransaction: body.large_transaction ?? DEFAULTS.large_transaction,
          syncFailures: body.sync_failures ?? DEFAULTS.sync_failures,
          weeklySummary: body.weekly_summary ?? DEFAULTS.weekly_summary,
          securityAlerts: body.security_alerts ?? DEFAULTS.security_alerts,
        });
      } else {
        if (body.alarm_fires !== undefined) row.alarmFires = body.alarm_fires;
        if (body.large_transaction !== undefined) row.largeTransaction = body.large_transaction;
        if (body.sync_failures !== undefined) row.syncFailures = body.sync_failures;
        if (body.weekly_summary !== undefined) row.weeklySummary = body.weekly_summary;
        if (body.security_alerts !== undefined) row.securityAlerts = body.security_alerts;
      }
      await em.flush();
      res.status(200).json(serialize(row));
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/users/me/notification-preferences", getNotificationPreferences),
      route("patch", "/api/v1/users/me/notification-preferences", updateNotificationPreferences),
    ],
  };
}
