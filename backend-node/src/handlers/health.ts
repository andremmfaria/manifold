/**
 * Phase F1 `health` resource group. Port of `main.py`'s bare `GET /health` route (mounted outside
 * `/api/v1`, on F0's public allowlist -- see `middleware/auth.ts::PUBLIC_ROUTES`). Python's probe
 * is a startup-time `SELECT 1`; this handler reuses the same query at request time via the shared
 * `EntityManager`, per the plan's F2 task 6 note ("the `GET /health` route's own runtime probe
 * reuses the same query") -- the STARTUP-time sweep/bootstrap sequence itself is Phase F2 task 6
 * (`src/startup/`, out of this task's scope; owned by the concurrent agent).
 */
import type { RequestHandler } from "express";
import type { EntityManager } from "@mikro-orm/core";

import { route, type HandlerRoute } from "./route-types.js";

export interface HealthHandlerDeps {
  forkEm: () => EntityManager;
}

export function createHealthHandlers(deps: HealthHandlerDeps): { routes: HandlerRoute[] } {
  const health: RequestHandler = (_req, res, next) => {
    void (async () => {
      const em = deps.forkEm();
      await em.getConnection().execute("select 1");
      res.status(200).json({ status: "ok", version: process.env.MANIFOLD_VERSION ?? "0.0.0" });
    })().catch(next);
  };

  return { routes: [route("get", "/health", health)] };
}
