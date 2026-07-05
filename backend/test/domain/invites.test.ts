import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";

import { MikroORM } from "@mikro-orm/sqlite";

import { ConflictError, createUser } from "../../src/domain/users.js";
import { InvalidInviteError, acceptInvite, createInvite } from "../../src/domain/invites.js";
import { UserInvite } from "../../src/entities/invites.js";
import { User } from "../../src/entities/users.js";

const SECRET_KEY = "test-secret-key-for-domain-invites-tests";

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [User, UserInvite],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

test("createInvite: creates an INACTIVE user with a placeholder password, plus an invite row carrying a hashed (not raw) token", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const admin = await createUser(
      em,
      { username: "admin1", password: "correct-password-1", isSuperadmin: true },
      SECRET_KEY,
    );

    const { user, invite, rawToken } = await createInvite(
      em,
      { username: "invitee1", email: "invitee1@example.com" },
      admin.id,
      SECRET_KEY,
    );

    assert.equal(user.username, "invitee1");
    assert.equal(user.isActive, false);
    assert.equal(user.mustChangePassword, true);
    assert.equal(user.isSuperadmin, false);
    assert.ok(rawToken.length > 0);
    // The raw token is never stored verbatim -- only its hash.
    assert.notEqual(invite.tokenHash, rawToken);
    assert.equal(invite.acceptedAt, undefined);
    assert.ok(invite.expiresAt.getTime() > Date.now());
  } finally {
    await orm.close();
  }
});

test("createInvite: is_superadmin flag is honored", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const admin = await createUser(
      em,
      { username: "admin2", password: "correct-password-1", isSuperadmin: true },
      SECRET_KEY,
    );
    const { user } = await createInvite(
      em,
      { username: "invitee2", email: "invitee2@example.com", isSuperadmin: true },
      admin.id,
      SECRET_KEY,
    );
    assert.equal(user.isSuperadmin, true);
  } finally {
    await orm.close();
  }
});

test("createInvite: an email already in use throws ConflictError", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const admin = await createUser(
      em,
      { username: "admin3", password: "correct-password-1", isSuperadmin: true },
      SECRET_KEY,
    );
    await createUser(
      em,
      { username: "existing3", password: "correct-password-1", email: "taken3@example.com" },
      SECRET_KEY,
    );
    await assert.rejects(
      () =>
        createInvite(
          em,
          { username: "invitee3", email: "taken3@example.com" },
          admin.id,
          SECRET_KEY,
        ),
      ConflictError,
    );
  } finally {
    await orm.close();
  }
});

test("acceptInvite: sets a real password, activates the user, clears must_change_password, marks the invite accepted", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const admin = await createUser(
      em,
      { username: "admin4", password: "correct-password-1", isSuperadmin: true },
      SECRET_KEY,
    );
    const { user, invite, rawToken } = await createInvite(
      em,
      { username: "invitee4", email: "invitee4@example.com" },
      admin.id,
      SECRET_KEY,
    );

    const accepted = await acceptInvite(em, rawToken, "brand-new-password-1");
    assert.equal(accepted.id, user.id);
    assert.equal(accepted.isActive, true);
    assert.equal(accepted.mustChangePassword, false);

    const refreshedInvite = await em.findOne(UserInvite, { id: invite.id });
    assert.ok(refreshedInvite?.acceptedAt);
  } finally {
    await orm.close();
  }
});

test("acceptInvite: an unknown token, an already-accepted invite, and an expired invite all throw the SAME InvalidInviteError shape", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const admin = await createUser(
      em,
      { username: "admin5", password: "correct-password-1", isSuperadmin: true },
      SECRET_KEY,
    );

    await assert.rejects(
      () => acceptInvite(em, "totally-unknown-token", "new-password-1"),
      InvalidInviteError,
    );

    const { rawToken: reusedToken } = await createInvite(
      em,
      { username: "invitee5a", email: "invitee5a@example.com" },
      admin.id,
      SECRET_KEY,
    );
    await acceptInvite(em, reusedToken, "first-password-1");
    await assert.rejects(
      () => acceptInvite(em, reusedToken, "second-password-1"),
      InvalidInviteError,
    );

    const { user: expiredUser, invite: expiredInvite, rawToken: expiredToken } = await createInvite(
      em,
      { username: "invitee5b", email: "invitee5b@example.com" },
      admin.id,
      SECRET_KEY,
    );
    expiredInvite.expiresAt = new Date(Date.now() - 1000);
    await em.flush();
    await assert.rejects(() => acceptInvite(em, expiredToken, "new-password-1"), InvalidInviteError);
    // The expired invite must NOT have silently activated the user.
    const stillInactive = await em.findOne(User, { id: expiredUser.id });
    assert.equal(stillInactive?.isActive, false);
  } finally {
    await orm.close();
  }
});
