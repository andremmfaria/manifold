import type { MikroORM } from "@mikro-orm/core";

import { bootstrapSuperadminIfNeeded } from "../domain/users.js";
import type { BootstrapSuperadminEnv } from "../domain/users.js";
import { registerAllNotifiers } from "../notifiers/registry.js";
import { registerAllProviders } from "../providers/registry.js";
import { healthProbe } from "./db.js";
import { sweepStaleSyncRuns } from "./stale-sync-sweep.js";

export { createOrmFromEnv, healthProbe } from "./db.js";
export { sweepStaleSyncRuns } from "./stale-sync-sweep.js";

export interface StartupLifecycleOptions {
  orm: MikroORM;
  secretKey: string;
  adminEnv: BootstrapSuperadminEnv;
}

export interface StartupLifecycleResult {
  staleSyncRunsSwept: number;
  healthy: boolean;
  bootstrappedSuperadminUsername: string | null;
}

/**
 * Port of `main.py`'s lifespan startup sequence, in Python's EXACT order (plan §8 Phase F2 task 6
 * acceptance -- this task's own scope is ordering + invocation, not re-implementing any of the
 * three steps, each already owned elsewhere):
 *
 *   1. Register providers/notifiers (`register_providers()`/`register_notifiers()` -- idempotent,
 *      matches Python calling both at the very top of `lifespan`).
 *   2. Stale-`SyncRun` sweep, committed before anything else touches the DB for real traffic.
 *   3. Health probe (`SELECT 1`) -- Python does this right after the sweep, before opening the
 *      bootstrap-superadmin session.
 *   4. Bootstrap-superadmin (Phase E task 8's `bootstrapSuperadminIfNeeded`, invoked -- not
 *      reimplemented -- here).
 *
 * Deliberately NOT ported here: Python's `broker.startup()`/`taskiq_init` (BullMQ's equivalent is
 * the separate `manifold-tasker` process, `jobs/tasker.ts` -- this Node port's ADR #3 decision,
 * not an app-process concern) and CORS/request-id middleware (Phase F1's `app.ts`).
 */
export async function runStartupLifecycle(
  options: StartupLifecycleOptions,
): Promise<StartupLifecycleResult> {
  const { orm, secretKey, adminEnv } = options;

  registerAllProviders();
  registerAllNotifiers();

  const sweepEm = orm.em.fork();
  const staleSyncRunsSwept = await sweepStaleSyncRuns(sweepEm);

  const healthy = await healthProbe(orm);

  const bootstrapEm = orm.em.fork();
  const created = await bootstrapSuperadminIfNeeded(bootstrapEm, adminEnv, secretKey);

  return {
    staleSyncRunsSwept,
    healthy,
    bootstrappedSuperadminUsername: created?.username ?? null,
  };
}
