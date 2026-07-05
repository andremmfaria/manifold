/**
 * Phase I.7 (plan §9 item 7) -- HTTP handler layer for the net-new `instance-settings` resource.
 * No Python source to port from. Superadmin-gated, singleton row (`id="default"`), same
 * get-or-create-on-write shape as `session-settings.ts`.
 */
import type { RequestHandler } from "express";

import { requireSuperadmin } from "../middleware/auth.js";
import { InstanceSettings } from "../entities/instance.js";
import type { HandlerDeps, HandlerRoute } from "./route-types.js";
import { route } from "./route-types.js";

const DEFAULTS = { name: "Manifold", timezone: "UTC", retention_days: 90 } as const;

function serialize(row: InstanceSettings | null) {
  if (row === null) {
    return { ...DEFAULTS, updated_at: undefined };
  }
  return {
    name: row.name,
    timezone: row.timezone,
    retention_days: row.retentionDays,
    updated_at: row.updatedAt.toISOString(),
  };
}

export function createInstanceSettingsHandlers(_deps: HandlerDeps): { routes: HandlerRoute[] } {
  const getInstanceSettings: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const row = await em.findOne(InstanceSettings, { id: "default" });
      res.status(200).json(serialize(row));
    })().catch(next);
  };

  const updateInstanceSettings: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const body = req.body as { name?: string; timezone?: string; retention_days?: number };
      let row = await em.findOne(InstanceSettings, { id: "default" });
      if (row === null) {
        row = em.create(InstanceSettings, {
          id: "default",
          name: body.name ?? DEFAULTS.name,
          timezone: body.timezone ?? DEFAULTS.timezone,
          retentionDays: body.retention_days ?? DEFAULTS.retention_days,
        });
      } else {
        if (body.name !== undefined) row.name = body.name;
        if (body.timezone !== undefined) row.timezone = body.timezone;
        if (body.retention_days !== undefined) row.retentionDays = body.retention_days;
      }
      await em.flush();
      res.status(200).json(serialize(row));
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/admin/instance", requireSuperadmin, getInstanceSettings),
      route("patch", "/api/v1/admin/instance", requireSuperadmin, updateInstanceSettings),
    ],
  };
}
