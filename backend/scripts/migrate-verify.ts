#!/usr/bin/env node
/**
 * Phase H task 3 (migration plan §8): the `migrate` service's cutover replacement for
 * `alembic upgrade head`. Cutover itself applies no new DDL (ADR #5) -- this asserts the target
 * DB ALREADY matches the expected schema and fails loudly if not, via `schema-diff.ts`'s existing
 * strict zero-semantic-difference check (Phase C task 5 acceptance), rather than attempting to
 * apply any migration.
 *
 * `schema-diff.ts` itself takes dialect-bare connection strings via `SCHEMA_DIFF_SQLITE_PATH` /
 * `SCHEMA_DIFF_POSTGRES_URL` / `SCHEMA_DIFF_MARIADB_URL` (see `.github/workflows/ci.yml`'s
 * schema-diff job) -- this thin adapter exists so the `migrate` service in
 * `docker-compose.yml`/`docker-compose.dev.yml` can keep using the SAME `DATABASE_URL`
 * (SQLAlchemy-style, `sqlite+aiosqlite://`/`postgresql+asyncpg://`/`mysql+aiomysql://`) every
 * other service already reads, rather than needing a second, differently-shaped env var wired
 * through compose just for this one service.
 */
import { sqlitePathFromUrl, stripSqlAlchemyDriverSuffix } from "../src/startup/db.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL environment variable is required");
  process.exit(2);
}

if (databaseUrl.startsWith("postgresql")) {
  process.env.SCHEMA_DIFF_POSTGRES_URL = stripSqlAlchemyDriverSuffix(databaseUrl);
} else if (databaseUrl.startsWith("mysql") || databaseUrl.startsWith("mariadb")) {
  process.env.SCHEMA_DIFF_MARIADB_URL = stripSqlAlchemyDriverSuffix(databaseUrl);
} else {
  process.env.SCHEMA_DIFF_SQLITE_PATH = sqlitePathFromUrl(databaseUrl);
}

// `schema-diff.ts`'s `main()` runs at import time (auto-invoked, no exported entrypoint) and
// calls `process.exit()` itself on both the pass and fail paths -- this import is the entire
// remaining body of this script by design, not an oversight.
await import("./schema-diff.js");
