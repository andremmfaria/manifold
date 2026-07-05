import type { MikroORM } from "@mikro-orm/core";

import { ALL_ENTITIES } from "../entities/index.js";

/**
 * Multi-dialect connection bootstrap, mirroring `manifold.database`'s `create_async_engine(
 * settings.database_url)` (SQLAlchemy dialect-prefixed URL: `sqlite+aiosqlite://`/
 * `postgresql+asyncpg://`/`mysql+aiomysql://`) and this repo's own established dynamic-import-
 * per-dialect convention (`scripts/schema-diff.ts`'s `buildTarget`). Dev/test entrypoints
 * (`src/index.ts`) hardcode `@mikro-orm/sqlite`; this is the one place that picks the right driver
 * package from `DATABASE_URL` for anything beyond local dev.
 */
/**
 * Explicit migrations config, needed by the Phase I `scripts/migrate.ts` Migrator CLI (this ORM
 * instance is shared between plain runtime use and migration runs -- there is no separate
 * Migrator-only config). Without this, MikroORM's `detectSourceFolder` auto-detect heuristic
 * silently leaves `path`/`pathTs` UNSET: it only fills in the `./migrations` default when the
 * default folder does NOT already exist, on the assumption that an existing folder means the path
 * was already configured deliberately elsewhere -- which isn't true here, since this repo never
 * called `MikroORM.init` with a `migrations` option before Phase I. Confirmed by reading
 * `@mikro-orm/core/utils/AbstractMigrator.js`'s `detectSourceFolder`: with a `src/` folder present
 * (true for `backend/`) AND `backend/migrations` present, its `!exists` guard is false, so `path`
 * is never assigned and `Migrator.getPending()` finds nothing. Set explicitly instead of relying
 * on the heuristic. `pathTs` matters because `scripts/migrate.ts` runs under `tsx` (TS mode).
 *
 * `snapshot: false`: MikroORM's default (`true`) writes a `.snapshot-<dbName>.json` file into
 * this folder after every successful `up()`, used to support its own diff-based `migration:create`
 * generator. This repo doesn't use that generator -- migrations here are hand-written (per the
 * Phase I coordinator's own instruction: "write them as ordinary migrations"), so the snapshot
 * has no consumer and would otherwise silently accumulate one throwaway JSON file per distinct
 * `DATABASE_URL` an operator ever points this at (dev machine, CI, staging, prod all differ) --
 * caught during this phase's own multi-dialect dry run testing (SQLite/Postgres/MariaDB each left
 * a stray `.snapshot-*.json` behind).
 */
const MIGRATIONS_CONFIG = { path: "./migrations", pathTs: "./migrations", snapshot: false };

export async function createOrmFromEnv(databaseUrl: string): Promise<MikroORM> {
  if (databaseUrl.startsWith("postgresql")) {
    const { MikroORM: PgMikroORM } = await import("@mikro-orm/postgresql");
    return PgMikroORM.init({
      clientUrl: stripSqlAlchemyDriverSuffix(databaseUrl),
      entities: [...ALL_ENTITIES],
      discovery: { warnWhenNoEntities: false },
      migrations: MIGRATIONS_CONFIG,
    });
  }
  if (databaseUrl.startsWith("mysql") || databaseUrl.startsWith("mariadb")) {
    const { MikroORM: MariaMikroORM } = await import("@mikro-orm/mariadb");
    return MariaMikroORM.init({
      clientUrl: stripSqlAlchemyDriverSuffix(databaseUrl),
      entities: [...ALL_ENTITIES],
      discovery: { warnWhenNoEntities: false },
      migrations: MIGRATIONS_CONFIG,
    });
  }
  const { MikroORM: SqliteMikroORM } = await import("@mikro-orm/sqlite");
  return SqliteMikroORM.init({
    dbName: sqlitePathFromUrl(databaseUrl),
    entities: [...ALL_ENTITIES],
    discovery: { warnWhenNoEntities: false },
    migrations: MIGRATIONS_CONFIG,
  });
}

/** `sqlite+aiosqlite://` / `postgresql+asyncpg://` -> the driver-suffix-free URL MikroORM's
 *  Postgres/MariaDB clients expect (they don't understand SQLAlchemy's `+driver` dialect suffix). */
export function stripSqlAlchemyDriverSuffix(url: string): string {
  return url.replace(/^([a-z]+)\+[a-z0-9]+:\/\//, "$1://");
}

/** SQLAlchemy's sqlite URL convention distinguishes relative from absolute by slash COUNT, not
 *  by the path content: `sqlite+aiosqlite:///data/manifold.db` (3 slashes total) is RELATIVE ->
 *  `data/manifold.db`; `sqlite+aiosqlite:////absolute/path.db` (4 slashes) is ABSOLUTE ->
 *  `/absolute/path.db`. (`:memory:` passes through unchanged.)
 *
 *  BUG FIX (found during Phase H task 1's server.ts smoke test): the prior version applied
 *  `.replace(/^\/\//, "/").replace(/^\//, "")` unconditionally to both cases, which strips the
 *  ONE leading slash an absolute path needs to keep, silently turning it into a relative path
 *  resolved against `process.cwd()` instead of the filesystem root -- reproduced directly with
 *  `better-sqlite3`, which then throws "Cannot open database because the directory does not
 *  exist" against a nonsense nested path. Never caught before because the only two call sites
 *  (`docker-compose.yml`'s `DATABASE_URL` default, `dev`'s `src/index.ts`) either use the
 *  3-slash relative form or bypass this function (`src/index.ts` passes `DATABASE_URL` straight
 *  to MikroORM's `dbName` with no URL parsing at all) -- this function's absolute-path branch
 *  had no test/caller exercising it until this phase's production entrypoint. */
export function sqlitePathFromUrl(url: string): string {
  if (url === ":memory:") {
    return url;
  }
  const withoutScheme = url.replace(/^sqlite(\+[a-z0-9]+)?:\/\//, "");
  if (withoutScheme.startsWith("//")) {
    return withoutScheme.slice(1); // 4 slashes total -> absolute: keep exactly one leading slash
  }
  return withoutScheme.replace(/^\//, ""); // 3 slashes total -> relative: strip the one slash
}

/**
 * Port of `main.py`'s `async with engine.connect() as conn: await conn.execute(text("SELECT
 * 1"))` -- a startup-time liveness probe. `GET /health`'s own runtime probe (owned by the
 * concurrent handler-layer agent) reuses this exact function, per the plan's parity note that
 * both call sites share one query.
 */
export async function healthProbe(orm: MikroORM): Promise<boolean> {
  await orm.em.getConnection().execute("SELECT 1");
  return true;
}
