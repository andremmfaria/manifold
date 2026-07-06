import { existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "../../drizzle/schema.sqlite.js";
import { runRoundtripChecks } from "./run-roundtrip.js";

export async function verifySqlite(): Promise<void> {
  const dataDir = path.resolve(import.meta.dirname, "../../.data");
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, `verify-dialects-sqlite-${Date.now()}.db`);

  const sqlite = new Database(dbPath);
  try {
    const db = drizzle(sqlite, { schema });
    migrate(db, {
      migrationsFolder: path.resolve(import.meta.dirname, "../../drizzle/migrations/sqlite"),
    });
    await runRoundtripChecks(db, schema, "sqlite");
  } finally {
    sqlite.close();
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-journal`, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  }
}
