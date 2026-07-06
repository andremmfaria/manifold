import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "../../drizzle/schema.sqlite.js";

const migrationsFolder = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../drizzle/migrations/sqlite",
);

/**
 * In-process SQLite Drizzle client. Used by repository unit/roundtrip tests
 * and local dev. Runtime dialect selection from `DATABASE_URL`
 * (postgres/mysql swaps, system-design.md §12) is wired when the API server
 * itself is bootstrapped (Milestone 3) — this is deliberately sqlite-only
 * for now, matching what Milestone 2's acceptance criteria actually exercise.
 */
export function createInMemorySqliteDb(): {
  db: ReturnType<typeof drizzle<typeof schema>>;
  schema: typeof schema;
  close: () => void;
} {
  const sqlite: Database.Database = new Database(":memory:");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder });
  return { db, schema, close: () => sqlite.close() };
}

export type SqliteDb = ReturnType<typeof createInMemorySqliteDb>["db"];
