/**
 * Node port of `manifold.domain.sync_schedule` (`backend/src/manifold/domain/sync_schedule.py`).
 * Pure mapping, no I/O -- kept as a standalone module (rather than folded into sync-engine.ts)
 * to mirror the Python module boundary exactly, since other domain code may need the mapping
 * without pulling in the rest of the sync engine.
 */

const INTERVAL_MAP: Readonly<Record<string, number>> = {
  "15m": 15,
  "1h": 60,
  "6h": 360,
  "1d": 1440,
};

const DEFAULT_MINUTES = 60;

/**
 * Map a `sync_interval` config value to minutes.
 *
 * Returns `null` for `"manual"` (never auto-sync). Returns `DEFAULT_MINUTES` for an absent
 * (`null`/`undefined`/empty-string) value, and also for any unrecognized string -- matching
 * Python's `_INTERVAL_MAP.get(value, _DEFAULT_MINUTES)` fallback exactly.
 */
export function intervalToMinutes(value: string | null | undefined): number | null {
  // Python's `if not value` catches `None` and `""` alike -- JS `!value` catches
  // `null`/`undefined`/`""` the same way.
  if (!value) {
    return DEFAULT_MINUTES;
  }
  if (value === "manual") {
    return null;
  }
  return INTERVAL_MAP[value] ?? DEFAULT_MINUTES;
}
