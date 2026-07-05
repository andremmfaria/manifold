// Deliberately non-UTC, set before any MikroORM/Date machinery is touched -- this is exactly the
// condition that would expose a naive-datetime/wrong-assumed-offset bug (plan §8 Phase C task 7).
process.env.TZ = "America/New_York";

import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";
import { MikroORM } from "@mikro-orm/sqlite";

import { ensureUtc } from "../../src/db/timezone.js";
import { ProviderConnection } from "../../src/entities/accounts.js";
import { withDekContext } from "../../src/crypto/dek-context.js";
import { User } from "../../src/entities/users.js";

test("ensureUtc is a no-op for an already-correct instant (JS Date has no naive state to fix)", () => {
  const d = new Date("2026-07-04T00:55:48.099Z");
  assert.equal(ensureUtc(d).getTime(), d.getTime());
});

/**
 * Task 7: verify MikroORM's SQLite datetime round-trip preserves the exact UTC instant
 * regardless of the server process's local timezone -- run with `TZ=America/New_York` (set
 * above) specifically to catch a naive-string/wrong-assumed-local-offset bug, which would shift
 * the read-back value by the zone's UTC offset (a multi-hour, unmistakable error).
 */
test("SQLite datetime column round-trips a UTC instant exactly under a non-UTC process timezone", async () => {
  assert.equal(
    process.env.TZ,
    "America/New_York",
    "sanity: TZ must actually be non-UTC for this test to mean anything",
  );

  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [User, ProviderConnection],
    discovery: { warnWhenNoEntities: false },
  });
  try {
    await orm.schema.create();
    const em = orm.em.fork();
    const dek = Buffer.alloc(32, 0x77);

    const knownInstant = new Date("2026-01-15T18:30:00.000Z");
    const user = em.create(User, {
      username: "tz-test",
      passwordHash: "x",
      isSuperadmin: false,
      isActive: true,
      mustChangePassword: false,
      encryptedDek: Buffer.alloc(0),
      createdAt: knownInstant,
      updatedAt: knownInstant,
    });
    await em.flush();

    const connId = await withDekContext(dek, async () => {
      const conn = em.create(ProviderConnection, {
        user,
        providerType: "json",
        status: "active",
        authStatus: "connected",
        consentExpiresAt: knownInstant,
        createdAt: knownInstant,
        updatedAt: knownInstant,
      });
      await em.flush();
      return conn.id;
    });

    const reloaded = await withDekContext(dek, () =>
      orm.em.fork().findOneOrFail(ProviderConnection, { id: connId }),
    );

    assert.equal(
      reloaded.consentExpiresAt?.getTime(),
      knownInstant.getTime(),
      "round-tripped instant must be byte-identical to what was written, not shifted by the " +
        "process's local UTC offset (America/New_York is UTC-5, an unmistakable 5-hour error if " +
        "this fails)",
    );
    assert.equal(reloaded.createdAt.getTime(), knownInstant.getTime());
  } finally {
    await orm.close();
  }
});

/**
 * Task 7 explicitly flags PostgreSQL/MariaDB as unverified beyond the harness's SQLite-only
 * evidence. Gated on env vars (same pattern as `scripts/schema-diff.ts`) so these run whenever a
 * real container is available and skip cleanly otherwise -- never fake a pass.
 */
async function verifyDialectTimezoneRoundTrip(dialect: "postgresql" | "mariadb", url: string) {
  const { MikroORM: DialectMikroORM } =
    dialect === "postgresql"
      ? await import("@mikro-orm/postgresql")
      : await import("@mikro-orm/mariadb");
  const schema = `tz_test_${Date.now()}`;
  const orm = await DialectMikroORM.init({
    clientUrl: url,
    entities: [User, ProviderConnection],
    discovery: { warnWhenNoEntities: false },
    schema: dialect === "postgresql" ? schema : undefined,
  });
  try {
    if (dialect === "postgresql") {
      // Fresh isolated schema per run.
      await orm.schema.create();
    }
    // MariaDB: no per-test schema isolation here -- reuse the real alembic-head `users`/
    // `provider_connections` tables already present in the target database (this file targets
    // the same container `scripts/schema-diff.ts` verifies against) rather than trying to stand
    // up a parallel schema MariaDB has no equivalently cheap primitive for in this setup.
    const em = orm.em.fork();
    const dek = Buffer.alloc(32, 0x77);
    const knownInstant = new Date("2026-01-15T18:30:00.000Z");
    const user = em.create(User, {
      username: `tz-${dialect}-${Date.now()}`,
      passwordHash: "x",
      isSuperadmin: false,
      isActive: true,
      mustChangePassword: false,
      encryptedDek: Buffer.alloc(0),
      createdAt: knownInstant,
      updatedAt: knownInstant,
    });
    await em.flush();
    const connId = await withDekContext(dek, async () => {
      const conn = em.create(ProviderConnection, {
        user,
        providerType: "json",
        status: "active",
        authStatus: "connected",
        consentExpiresAt: knownInstant,
        createdAt: knownInstant,
        updatedAt: knownInstant,
      });
      await em.flush();
      return conn.id;
    });
    const reloaded = await withDekContext(dek, () =>
      orm.em.fork().findOneOrFail(ProviderConnection, { id: connId }),
    );
    assert.equal(reloaded.consentExpiresAt?.getTime(), knownInstant.getTime());
  } finally {
    if (dialect === "postgresql") {
      await orm.em.getConnection().execute(`drop schema if exists "${schema}" cascade`);
    }
    await orm.close();
  }
}

test(
  "PostgreSQL datetime column round-trips a UTC instant exactly under a non-UTC process timezone",
  { skip: !process.env.SCHEMA_DIFF_POSTGRES_URL && "SCHEMA_DIFF_POSTGRES_URL not set" },
  async () => {
    await verifyDialectTimezoneRoundTrip("postgresql", process.env.SCHEMA_DIFF_POSTGRES_URL!);
  },
);

test(
  "MariaDB datetime column round-trips a UTC instant exactly under a non-UTC process timezone",
  { skip: !process.env.SCHEMA_DIFF_MARIADB_URL && "SCHEMA_DIFF_MARIADB_URL not set" },
  async () => {
    await verifyDialectTimezoneRoundTrip("mariadb", process.env.SCHEMA_DIFF_MARIADB_URL!);
  },
);
