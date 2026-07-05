import assert from "node:assert/strict";
import "reflect-metadata";
import test from "node:test";
import type { MikroORM } from "@mikro-orm/core";

import { withDekContext } from "../../src/crypto/dek-context.js";
import { extractIdentifiers, resolveAccountIdentity } from "../../src/domain/account-identity.js";
import { Account, AccountIdentifier } from "../../src/entities/accounts.js";
import {
  ACCOUNT_NUM,
  SECRET,
  SORT_CODE,
  makeAccountRow,
  makeConnection,
  makeOrm,
  makeUser,
} from "./identity-test-helpers.js";

/**
 * Golden test case 7 (db-operation-inventory.md): concurrent first-sight of the same
 * `(user_id, id_type, value_hmac, currency)` produces exactly one INSERT; the loser catches the
 * unique-constraint violation and re-SELECTs to the winner's row, with no lost update and no
 * unhandled exception.
 *
 * SAVEPOINT-PER-DIALECT EVIDENCE (plan §8 Phase E task 1's amendment): before writing
 * `getOrInsertIdentifier` in `account-identity.ts`, a throwaway query-logging script was run
 * against sqlite (`:memory:`) and this repo's docker `manifold-pg-phasec`/`manifold-maria-phasec`
 * containers, wrapping `em.transactional(cb)` inside an already-active `em.transactional(...)`.
 * Observed SQL (verbatim, all three dialects):
 *   begin / savepoint "trx1" / <nested work> / release savepoint "trx1" / commit   (success path)
 *   begin / savepoint "trx1" / <nested throw> / rollback to savepoint "trx1" / commit  (error path)
 * Postgres and MariaDB used identical statement shapes (only quoting differs: `"trx1"` vs
 * `` `trx1` ``); the outer transaction was NOT poisoned by the rollback-to-savepoint on any
 * dialect (a normal query after the caught error still succeeded). This confirms MikroORM 7.1.5's
 * nested `em.transactional()` needs no raw-driver-connection fallback for this plan's savepoint
 * requirement -- the primary path (`getOrInsertIdentifier`'s own nested `em.transactional()` +
 * `UniqueConstraintViolationException` catch) is sufficient on sqlite, PostgreSQL, AND MariaDB.
 *
 * The scratch verification script itself was not checked in (a one-off throwaway, not a durable
 * test asset); this file's sqlite race test below re-derives the same evidence as a durable,
 * always-run assertion. The PostgreSQL/MariaDB variants of this exact race are additionally gated
 * behind env vars, following `test/schema/timezone.test.ts`'s own gating convention, so they run
 * whenever a real container is reachable and skip cleanly otherwise (never fake a pass).
 */

async function runConcurrentRaceTest(orm: MikroORM): Promise<void> {
  const em = orm.em.fork();
  const testUser = await makeUser(em);
  const connA = await makeConnection(em, testUser);
  const connB = await makeConnection(em, testUser);

  // Two accounts under different connections, both about to expose the SAME IBAN for the
  // first time -- this is exactly the concurrent-first-sight race `getOrInsertIdentifier`'s
  // savepoint exists to handle (two sync workers racing to insert the same identifier row).
  const iban = "GB29NWBK60161331926819";
  const acctA = await makeAccountRow(em, testUser, connA, { iban });
  const acctB = await makeAccountRow(em, testUser, connB, { iban });

  const data = { providerAccountId: "race", accountType: "TRANSACTION", currency: "GBP", iban };

  // Two SEPARATE EntityManager forks (mirroring two concurrent workers/connections), racing via
  // Promise.all so their SELECT-then-INSERT windows genuinely interleave rather than running
  // strictly sequentially.
  const emA = orm.em.fork();
  const emB = orm.em.fork();

  await Promise.all([
    withDekContext(testUser.dek, async () => {
      const rows = extractIdentifiers(data, testUser.user.id, "json", SECRET);
      const acct = await emA.findOneOrFail(Account, { id: acctA.id });
      await resolveAccountIdentity(emA, acct, rows, testUser.user.id);
      await emA.flush();
    }),
    withDekContext(testUser.dek, async () => {
      const rows = extractIdentifiers(data, testUser.user.id, "json", SECRET);
      const acct = await emB.findOneOrFail(Account, { id: acctB.id });
      await resolveAccountIdentity(emB, acct, rows, testUser.user.id);
      await emB.flush();
    }),
  ]);

  // Exactly one INSERT won: exactly one live `iban` AccountIdentifier row for this user.
  const liveIbanRows = await em.find(AccountIdentifier, {
    user: testUser.user.id,
    idType: "iban",
    retiredAt: null,
  } as never);
  assert.equal(liveIbanRows.length, 1, "exactly one live iban identifier row after the race");

  // The loser recovered via re-SELECT: both accounts converge on the SAME identity, no lost update.
  const [aAfter, bAfter] = await withDekContext(testUser.dek, () =>
    Promise.all([
      em.findOneOrFail(Account, { id: acctA.id }),
      em.findOneOrFail(Account, { id: acctB.id }),
    ]),
  );
  assert.notEqual(aAfter.identity, null);
  assert.notEqual(bAfter.identity, null);
  assert.equal(
    String(aAfter.identity!.id),
    String(bAfter.identity!.id),
    "no lost update -- both converge",
  );
}

test("golden case 7 (sqlite): concurrent first-sight race -> exactly one INSERT, loser recovers", async () => {
  const orm = await makeOrm();
  try {
    await runConcurrentRaceTest(orm);
  } finally {
    await orm.close();
  }
});

/**
 * Same race, against a real PostgreSQL container (gated -- see module doc comment). Uses a fresh
 * per-run schema so repeated runs don't collide.
 */
test(
  "golden case 7 (PostgreSQL): concurrent first-sight race -> exactly one INSERT, loser recovers",
  { skip: !process.env.SCHEMA_DIFF_POSTGRES_URL && "SCHEMA_DIFF_POSTGRES_URL not set" },
  async () => {
    const { MikroORM: PgMikroORM } = await import("@mikro-orm/postgresql");
    const { User } = await import("../../src/entities/users.js");
    const {
      Account: AccountEntity,
      AccountIdentifier: AccountIdentifierEntity,
      AccountIdentity,
      ProviderConnection,
    } = await import("../../src/entities/accounts.js");
    const { Event } = await import("../../src/entities/events.js");

    const schema = `identity_savepoint_${Date.now()}`;
    const orm = await PgMikroORM.init({
      clientUrl: process.env.SCHEMA_DIFF_POSTGRES_URL!,
      entities: [
        User,
        ProviderConnection,
        AccountEntity,
        AccountIdentity,
        AccountIdentifierEntity,
        Event,
      ],
      discovery: { warnWhenNoEntities: false },
      schema,
    });
    try {
      await orm.schema.create();
      await runConcurrentRaceTest(orm);
    } finally {
      await orm.em.getConnection().execute(`drop schema if exists "${schema}" cascade`);
      await orm.close();
    }
  },
);

/**
 * Same race, against a real MariaDB container (gated). Reuses the shared alembic-head-shaped
 * database (same pattern as `test/schema/timezone.test.ts`'s MariaDB variant) -- no per-test
 * schema isolation primitive as cheap as PostgreSQL's `CREATE SCHEMA` is available here, so every
 * user/account row this test creates uses a fresh random UUID and never collides with other runs.
 */
test(
  "golden case 7 (MariaDB): concurrent first-sight race -> exactly one INSERT, loser recovers",
  { skip: !process.env.SCHEMA_DIFF_MARIADB_URL && "SCHEMA_DIFF_MARIADB_URL not set" },
  async () => {
    const { MikroORM: MariaMikroORM } = await import("@mikro-orm/mariadb");
    const { User } = await import("../../src/entities/users.js");
    const {
      Account: AccountEntity,
      AccountIdentifier: AccountIdentifierEntity,
      AccountIdentity,
      ProviderConnection,
    } = await import("../../src/entities/accounts.js");
    const { Event } = await import("../../src/entities/events.js");

    const orm = await MariaMikroORM.init({
      clientUrl: process.env.SCHEMA_DIFF_MARIADB_URL!,
      entities: [
        User,
        ProviderConnection,
        AccountEntity,
        AccountIdentity,
        AccountIdentifierEntity,
        Event,
      ],
      discovery: { warnWhenNoEntities: false },
    });
    try {
      await runConcurrentRaceTest(orm);
    } finally {
      await orm.close();
    }
  },
);
