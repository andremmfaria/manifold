import assert from "node:assert/strict";
import { fixtures } from "./fixtures.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySchema = any;

/**
 * Insert one fixture row per v0 table (in FK dependency order), select it
 * back, and assert every column round-trips byte-for-byte / value-for-value.
 * Shared across all three dialect adapters — same fixtures, same
 * assertions, only the `db`/`schema` module differs per call site.
 */
export async function runRoundtripChecks(
  db: AnyDb,
  schema: AnySchema,
  dialect: string,
): Promise<void> {
  const order: [string, AnySchema][] = [
    ["user", schema.user],
    ["connection", schema.connection],
    ["session", schema.session],
    ["invite", schema.invite],
    ["sync_run", schema.syncRun],
    ["account", schema.account],
    ["provider_account_link", schema.providerAccountLink],
    ["balance_snapshot", schema.balanceSnapshot],
    ["transaction", schema.transaction],
    ["instance_settings", schema.instanceSettings],
  ];

  for (const [name, table] of order) {
    const fixture = (fixtures as Record<string, Record<string, unknown>>)[name];
    if (!fixture) throw new Error(`no fixture defined for table "${name}"`);
    await db.insert(table).values(fixture);
    const rows = await db.select().from(table);
    assert.equal(rows.length, 1, `[${dialect}] ${name}: expected exactly 1 row after insert`);

    const row = rows[0] as Record<string, unknown>;
    for (const [column, expected] of Object.entries(fixture)) {
      const actual = row[column];
      assert.deepEqual(
        actual,
        expected,
        `[${dialect}] ${name}.${column}: round-trip mismatch — inserted ${JSON.stringify(expected)}, read back ${JSON.stringify(actual)}`,
      );
      if (typeof expected === "string") {
        assert.ok(
          typeof actual === "string" && actual.length === expected.length,
          `[${dialect}] ${name}.${column}: length mismatch (possible truncation) — expected ${expected.length} chars, got ${(actual as string)?.length}`,
        );
      }
    }
  }

  console.log(`[${dialect}] round-trip fidelity OK across all ${order.length} v0 tables.`);
}
