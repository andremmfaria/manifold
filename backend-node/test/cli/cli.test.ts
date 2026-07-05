import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";

import { MikroORM } from "@mikro-orm/sqlite";

import { withUserDek } from "../../src/auth/dek.js";
import { runBackfillIdentities } from "../../src/cli/backfill-identities.js";
import { checkConfig } from "../../src/cli/check-config.js";
import { runCreateUser } from "../../src/cli/create-user.js";
import { ALL_ENTITIES } from "../../src/entities/index.js";
import { Account, ProviderConnection } from "../../src/entities/accounts.js";
import { User } from "../../src/entities/users.js";
import { ConflictError } from "../../src/domain/users.js";

const SECRET_KEY = "test-secret-key-for-cli-tests";

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [...ALL_ENTITIES],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

test("runCreateUser: creates a user with the requested role, rejects a duplicate username", async () => {
  const orm = await makeOrm();
  try {
    const result = await runCreateUser(
      orm,
      { username: "clara", password: "pw123456", role: "superadmin", mustChangePassword: true },
      SECRET_KEY,
    );
    assert.equal(result.username, "clara");
    assert.equal(result.role, "superadmin");

    await assert.rejects(
      () =>
        runCreateUser(
          orm,
          {
            username: "clara",
            password: "different-pw",
            role: "regular",
            mustChangePassword: false,
          },
          SECRET_KEY,
        ),
      ConflictError,
    );
  } finally {
    await orm.close();
  }
});

test("runBackfillIdentities: processes every user with an unassigned account, is idempotent on a second run", async () => {
  const orm = await makeOrm();
  try {
    const created = await runCreateUser(
      orm,
      { username: "dave", password: "pw123456", role: "regular", mustChangePassword: false },
      SECRET_KEY,
    );
    const em = orm.em.fork();
    const user = await em.findOneOrFail(User, { username: created.username });

    await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const connection = ownerEm.create(ProviderConnection, {
        user: ownerEm.getReference(User, user.id),
        providerType: "truelayer",
        status: "active",
        authStatus: "connected",
      });
      await ownerEm.flush();
      ownerEm.create(Account, {
        user: ownerEm.getReference(User, user.id),
        providerConnection: connection,
        providerAccountId: "acc-1",
        accountType: "current",
        currency: "GBP",
        iban: "GB29NWBK60161331926819",
        isActive: true,
      });
      await ownerEm.flush();
    });

    const first = await runBackfillIdentities(orm, SECRET_KEY);
    assert.equal(first.usersProcessed, 1);
    assert.equal(first.accountsProcessed, 1);

    const second = await runBackfillIdentities(orm, SECRET_KEY);
    assert.equal(second.usersProcessed, 0, "no unassigned accounts remain -- idempotent no-op");
    assert.equal(second.accountsProcessed, 0);
  } finally {
    await orm.close();
  }
});

test("checkConfig: warns (not errors) on missing ADMIN_USERNAME/ADMIN_PASSWORD, errors only on an empty SECRET_KEY", async () => {
  const missingAdmin = checkConfig({ SECRET_KEY: "some-secret" });
  assert.equal(missingAdmin.ok, true);
  assert.equal(missingAdmin.warnings.length, 2);
  assert.equal(missingAdmin.errors.length, 0);

  const emptySecret = checkConfig({ SECRET_KEY: "" });
  assert.equal(emptySecret.ok, false);
  assert.ok(emptySecret.errors[0].includes("SECRET_KEY"));

  const fullyConfigured = checkConfig({
    SECRET_KEY: "s",
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD: "pw",
    DATABASE_URL: "sqlite+aiosqlite:///data/manifold.db",
    REDIS_URL: "redis://localhost:6379/0",
  });
  assert.equal(fullyConfigured.ok, true);
  assert.equal(fullyConfigured.warnings.length, 0);
  assert.deepEqual(fullyConfigured.info, [
    "database_url    = sqlite+aiosqlite:///data/manifold.db",
    "redis_url       = redis://localhost:6379/0",
  ]);
});
