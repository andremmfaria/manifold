import assert from "node:assert/strict";
import test from "node:test";

import { sqlitePathFromUrl, stripSqlAlchemyDriverSuffix } from "../../src/startup/db.js";

// Regression test for the bug found live during Phase H task 1 (server.ts smoke test):
// `sqlitePathFromUrl` previously stripped the one leading slash an ABSOLUTE sqlite path needs to
// keep, silently truncating it into a relative path resolved against `process.cwd()` --
// reproduced end-to-end against a real `better-sqlite3` connection ("Cannot open database because
// the directory does not exist" against a nonsense nested path). Never caught before because
// every existing call site either used the 3-slash relative form (docker-compose.yml's
// `DATABASE_URL` default) or bypassed this function entirely (`src/index.ts` passes
// `DATABASE_URL` straight through to MikroORM's `dbName`, no URL parsing).
test("sqlitePathFromUrl: 3 slashes (SQLAlchemy relative convention) -> relative path", () => {
  assert.equal(sqlitePathFromUrl("sqlite+aiosqlite:///data/manifold.db"), "data/manifold.db");
  assert.equal(sqlitePathFromUrl("sqlite:///data/manifold.db"), "data/manifold.db");
});

test("sqlitePathFromUrl: 4 slashes (SQLAlchemy absolute convention) -> absolute path, THE BUG THIS FIXES", () => {
  assert.equal(
    sqlitePathFromUrl("sqlite+aiosqlite:////var/lib/manifold/manifold.db"),
    "/var/lib/manifold/manifold.db",
  );
  assert.equal(sqlitePathFromUrl("sqlite:////tmp/x/manifold.db"), "/tmp/x/manifold.db");
});

test("sqlitePathFromUrl: :memory: passes through unchanged", () => {
  assert.equal(sqlitePathFromUrl(":memory:"), ":memory:");
});

test("stripSqlAlchemyDriverSuffix: drops the +driver suffix, keeps the rest of the URL intact", () => {
  assert.equal(
    stripSqlAlchemyDriverSuffix("postgresql+asyncpg://user:pw@host:5432/db"),
    "postgresql://user:pw@host:5432/db",
  );
  assert.equal(
    stripSqlAlchemyDriverSuffix("mysql+aiomysql://user:pw@host:3306/db"),
    "mysql://user:pw@host:3306/db",
  );
});
