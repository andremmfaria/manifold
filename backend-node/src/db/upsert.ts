import type { EntityData, EntityManager, EntityName } from "@mikro-orm/core";

/**
 * Node port of `manifold.domain._upsert.upsert`/`upsert_and_fetch` (`backend/src/manifold/domain/
 * _upsert.py` + `database/backends/*.py`'s per-dialect `upsert()`).
 *
 * Python's version hand-rolls SQLAlchemy's `insert().on_conflict_do_update()` (sqlite/pg) vs
 * `insert().on_duplicate_key_update()` (mariadb) because SQLAlchemy has no portable upsert
 * abstraction. MikroORM's `em.upsert()` (v7.1.5) already IS that portable abstraction --
 * `onConflictFields` targets an arbitrary column set (not just the PK/a single unique
 * constraint) and `onConflictExcludeFields` removes columns from the update set, compiling to
 * `ON CONFLICT (...) DO UPDATE SET ...` on sqlite/pg and `ON DUPLICATE KEY UPDATE ...` on
 * mariadb under the hood -- so this is a thin policy wrapper over `em.upsert()`, not a
 * from-scratch QueryBuilder implementation (verified empirically against `db-operation-
 * inventory.md`'s golden cases 1-4, see `test/schema/upsert-golden.test.ts`).
 *
 * `createdAt` is ALWAYS excluded from the update set (oldest-wins immutability, plan §13.1) --
 * every call site in this schema relies on this, so it is not an opt-in flag but a hardcoded
 * default no caller can accidentally omit. `id` is ALSO always excluded: MikroORM's
 * `onConflictExcludeFields` does not implicitly protect the PK, and since this wrapper must
 * supply a fresh generated `id` on every call (see below -- `em.upsert()` takes a plain data
 * object, so `UuidEntity`'s `id = crypto.randomUUID()` field initializer never runs), an
 * unexcluded `id` would let a conflict-triggered UPDATE silently overwrite the existing row's
 * real PK with that fresh random value on every call -- empirically confirmed while building
 * `test/schema/upsert-golden.test.ts` (golden case 1's `row_id_stable` assertion failed until
 * this was added).
 */
export interface UpsertOptions<Entity extends object> {
  /** Arbitrary conflict-target column set, e.g. `["providerConnection", "providerAccountId"]`
   *  for `accounts`, or `["identityDedupHash"]` / `["dedupHash"]` for the two `transactions`
   *  dedup tiers -- NOT required to be the PK. */
  conflictFields: (keyof Entity & string)[];
  /** Additional fields to exclude from the update set, beyond the always-excluded `createdAt`. */
  excludeFromUpdate?: (keyof Entity & string)[];
}

export async function upsertEntity<Entity extends object>(
  em: EntityManager,
  entityName: EntityName<Entity>,
  data: EntityData<Entity>,
  options: UpsertOptions<Entity>,
): Promise<Entity> {
  const exclude = new Set<string>(options.excludeFromUpdate ?? []);
  exclude.add("createdAt");
  exclude.add("id");

  // `em.upsert()` takes a plain data object, not an `em.create()`-constructed instance -- class
  // field initializers (e.g. `UuidEntity.id = crypto.randomUUID()`) never run, so the PK must be
  // supplied explicitly for the insert branch. Every entity this abstraction targets
  // (Account/Card/DirectDebit/StandingOrder/Transaction) uses a `String(36)` uuid4 PK.
  const payload: EntityData<Entity> =
    "id" in (data as object) ? data : { ...data, id: crypto.randomUUID() };

  return em.upsert(entityName, payload, {
    onConflictFields: options.conflictFields,
    onConflictAction: "merge",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    onConflictExcludeFields: [...exclude] as any,
  });
}
