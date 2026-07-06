import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "../../drizzle/schema.sqlite.js";

const migrationsFolder = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../drizzle/migrations/sqlite",
);

export type AppDb = ReturnType<typeof drizzle<typeof schema>>;

/**
 * Runtime DB client, selected from `DATABASE_URL` (system-design.md §12).
 * v0 ships SQLite as the default and only *running* database — Postgres and
 * MariaDB are v1 upgrades per system-design.md §2 ("PostgreSQL and MariaDB
 * support alongside SQLite" is listed as a v1 line item). The schema itself
 * is already verified against all three dialects from Milestone 1
 * (`npm run db:verify-dialects`); wiring the pg/mysql runtime drivers here is
 * v1 scope, not required for the v0 walking skeleton.
 */
export function createDb(databaseUrl: string): { db: AppDb; close: () => void } {
  if (!databaseUrl.startsWith("file:")) {
    throw new Error(
      `Unsupported DATABASE_URL scheme for v0 runtime: "${databaseUrl}". ` +
        `Only "file:" (sqlite) is supported until v1 adds postgres/mysql runtime drivers.`,
    );
  }
  const filePath = databaseUrl.slice("file:".length);
  const sqlite = filePath === ":memory:" ? new Database(":memory:") : new Database(filePath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder });
  return { db, close: () => sqlite.close() };
}

export { schema };
