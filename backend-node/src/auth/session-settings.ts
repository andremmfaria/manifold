/**
 * Node port of `api/session_settings.py::get_idle_ttl_seconds` -- the one function `deps.py`
 * imports (lazily, to dodge a circular import) for its idle-timeout enforcement. The Phase F1
 * `session-settings` resource handlers (GET/PUT, superadmin-gated) will wrap the same
 * `InstanceSessionSettings` row this reads; this module owns the read path because the auth
 * middleware (Phase F0) needs it before any handler layer exists.
 */
import type { EntityManager } from "@mikro-orm/core";

import { InstanceSessionSettings } from "../entities/instance.js";

/** Matches `Settings.session_idle_ttl_seconds`' default (`config.py`). */
export const DEFAULT_IDLE_TTL_SECONDS = 900;

/** Returns the configured idle TTL, falling back to `defaultSeconds` if no row exists yet
 *  (matches Python: `row is None` -> `settings.session_idle_ttl_seconds`). */
export async function getIdleTtlSeconds(
  em: EntityManager,
  defaultSeconds: number = DEFAULT_IDLE_TTL_SECONDS,
): Promise<number> {
  const row = await em.findOne(InstanceSessionSettings, { id: "default" });
  return row === null ? defaultSeconds : row.idleTtlSeconds;
}
