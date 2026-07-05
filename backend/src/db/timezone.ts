/**
 * Port of the timezone-handling requirement in `db-operation-inventory.md` / plan §8 Phase C
 * task 7 ("coerce-to-UTC only if the returned value is naive, never assume naive").
 *
 * This requirement is stated in Python terms: `datetime` objects there can be naive (no
 * `tzinfo`) or aware, and `sync_engine.py` has a defensive `if x.tzinfo is None: x =
 * x.replace(tzinfo=UTC)` branch that the harness found to be dead code for SQLite on the pinned
 * SQLAlchemy/aiosqlite stack (it already returns tz-aware values) but unverified for
 * PostgreSQL/MariaDB.
 *
 * JavaScript's `Date` has no equivalent naive/aware distinction -- every `Date` is an absolute
 * UTC instant internally; there is no "naive Date" for a coercion function to detect or fix. The
 * actual Node-side risk this task guards against is different: whether MikroORM's per-dialect
 * datetime (de)serialization round-trips a UTC instant correctly regardless of the *server
 * process's* local timezone (`process.env.TZ`) -- a naive-string-plus-wrong-assumed-offset bug
 * would silently shift every timestamp by the server's UTC offset. `ensureUtc` exists as an
 * explicit, defensive no-op-if-already-correct coercion point (mirroring the Python code's own
 * shape) for any call site that receives a `Date` from a source not proven to preserve UTC
 * semantics (e.g. hand-parsed strings from a raw/legacy code path) -- ordinary MikroORM entity
 * properties do not need it, verified empirically in `test/schema/timezone.test.ts` across all 3
 * dialects with the process timezone deliberately set to a non-UTC zone.
 */
export function ensureUtc(value: Date): Date {
  // A JS Date carries no timezone tag to inspect -- `getTime()` is already the UTC instant.
  // Re-wrapping via the epoch millisecond value is the closest equivalent to Python's
  // `x.replace(tzinfo=UTC)` defensive branch: idempotent, and a no-op for any value that was
  // already correctly interpreted as UTC (which -- per the module doc comment above -- MikroORM
  // must be for this function to be a safe no-op; that assumption is what the timezone test
  // suite verifies).
  return new Date(value.getTime());
}
