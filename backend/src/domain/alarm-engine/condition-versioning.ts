/**
 * Golden case 23 (db-operation-inventory.md): "Alarm condition versioning" -- PATCH with a changed
 * condition snapshots the OLD condition into `AlarmDefinitionVersion` and bumps
 * `condition_version`; an unchanged condition writes no version row. Ported from
 * `manifold.api.alarms.update_alarm`'s inline logic (the Python version of this lives in the HTTP
 * handler, not the `alarm_engine` package -- the plan assigns this golden case to this task
 * regardless, since Phase F1's future handler is meant to delegate to a domain function rather
 * than reimplement the diff/bump logic inline).
 *
 * This module is intentionally free of any MikroORM/EntityManager dependency: it takes and
 * returns plain data so it's usable both by a future HTTP handler (Phase F1, out of this task's
 * scope) and directly by this task's own integration tests.
 */

export interface ConditionUpdatePlan {
  /** `null` when the condition is unchanged -- no `AlarmDefinitionVersion` row should be written. */
  versionSnapshot: { version: number; condition: unknown } | null;
  nextCondition: unknown;
  nextConditionVersion: number;
}

/**
 * Deep structural equality over JSON-compatible values (object/array/string/number/boolean/null),
 * matching Python's `!=` on dicts/lists (order-independent for object keys, order-sensitive for
 * array elements). A `JSON.stringify` comparison would be order-sensitive for object keys too and
 * could false-positive a "changed" version bump for a condition whose keys were merely
 * re-serialized in a different order.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    const aKeys = Object.keys(a as Record<string, unknown>);
    const bKeys = Object.keys(b as Record<string, unknown>);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every(
      (key) =>
        Object.hasOwn(b as Record<string, unknown>, key) &&
        deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    );
  }
  return false;
}

/**
 * Plans the version-snapshot + bump for a condition update. Port of:
 * ```python
 * if payload.condition != alarm.condition:
 *     session.add(AlarmDefinitionVersion(
 *         alarm_definition_id=str(alarm.id),
 *         version=alarm.condition_version,
 *         condition=alarm.condition,
 *     ))
 *     alarm.condition = payload.condition
 *     alarm.condition_version += 1
 * else:
 *     alarm.condition = payload.condition
 * ```
 */
export function planConditionUpdate(
  current: { condition: unknown; conditionVersion: number },
  newCondition: unknown,
): ConditionUpdatePlan {
  if (deepEqual(newCondition, current.condition)) {
    return {
      versionSnapshot: null,
      nextCondition: newCondition,
      nextConditionVersion: current.conditionVersion,
    };
  }
  return {
    versionSnapshot: { version: current.conditionVersion, condition: current.condition },
    nextCondition: newCondition,
    nextConditionVersion: current.conditionVersion + 1,
  };
}
