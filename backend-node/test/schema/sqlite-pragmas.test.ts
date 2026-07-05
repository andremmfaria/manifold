import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import "reflect-metadata";
import { MikroORM } from "@mikro-orm/sqlite";

import { ManifoldSqliteDriver } from "../../src/db/sqlite-driver.js";
import { User, UserSession } from "../../src/entities/users.js";

/**
 * Inventory finding F9 / Phase C acceptance: MikroORM's SQLite driver must apply the same
 * connect-time PRAGMAs Python's `backends/sqlite.py` `_on_connect` sets (`journal_mode=WAL`,
 * `synchronous=NORMAL`, `foreign_keys=ON`) -- verified here by inspection of the actual PRAGMA
 * values on a live connection, not assumed from MikroORM defaults. `foreign_keys=ON` specifically
 * gates whether SQLite honors any of this schema's CASCADE deletes.
 */
test("ManifoldSqliteDriver applies journal_mode=WAL, synchronous=NORMAL, foreign_keys=ON at connect time", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "manifold-pragma-"));
  const dbPath = path.join(dir, "pragma-test.db");

  const orm = await MikroORM.init({
    dbName: dbPath,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    driver: ManifoldSqliteDriver as any,
    entities: [User],
    discovery: { warnWhenNoEntities: false },
  });
  try {
    const connection = orm.em.getConnection();

    const journalMode = (await connection.execute("PRAGMA journal_mode")) as Array<{
      journal_mode: string;
    }>;
    assert.equal(journalMode[0].journal_mode.toLowerCase(), "wal");

    const synchronous = (await connection.execute("PRAGMA synchronous")) as Array<{
      synchronous: number;
    }>;
    // SQLite PRAGMA synchronous: 0=OFF, 1=NORMAL, 2=FULL.
    assert.equal(synchronous[0].synchronous, 1);

    const foreignKeys = (await connection.execute("PRAGMA foreign_keys")) as Array<{
      foreign_keys: number;
    }>;
    assert.equal(foreignKeys[0].foreign_keys, 1);
  } finally {
    await orm.close();
  }
});

/** F9: `foreign_keys=ON` must actually gate CASCADE behavior, not just report as enabled. */
test("foreign_keys=ON actually enforces referential integrity (a bare INSERT with a bad FK is rejected)", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "manifold-pragma-fk-"));
  const dbPath = path.join(dir, "fk-test.db");

  const orm = await MikroORM.init({
    dbName: dbPath,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    driver: ManifoldSqliteDriver as any,
    entities: [User, UserSession],
    discovery: { warnWhenNoEntities: false },
  });
  try {
    await orm.schema.create();
    const connection = orm.em.getConnection();
    await assert.rejects(
      () =>
        connection.execute(
          "insert into user_sessions (id, user_id, device_cookie_hash, last_seen_at, created_at) " +
            "values ('11111111-1111-1111-1111-111111111111', 'does-not-exist', 'x', datetime('now'), datetime('now'))",
        ),
      /FOREIGN KEY constraint failed/i,
    );
  } finally {
    await orm.close();
  }
});
