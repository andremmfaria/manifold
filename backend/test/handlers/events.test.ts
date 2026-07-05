import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";
import type { MikroORM } from "@mikro-orm/core";

import { withUserDek } from "../../src/auth/dek.js";
import { Event } from "../../src/entities/events.js";
import { AccountAccess, User } from "../../src/entities/users.js";
import { makeOrm, makeUser, buildApp, request, SECRET_KEY } from "./test-helpers.js";

async function login(app: Express, username: string, password: string) {
  const res = await request(app, {
    method: "POST",
    path: "/api/v1/auth/login",
    body: { username, password },
  });
  assert.equal(res.status, 200);
  return res.cookies;
}

async function seedEvent(
  orm: MikroORM,
  owner: User,
  opts: { explanation?: string; recordedAt?: Date } = {},
): Promise<string> {
  const em = orm.em.fork();
  return withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
    const now = opts.recordedAt ?? new Date();
    const event = ownerEm.create(Event, {
      eventType: "transaction_detected",
      sourceType: "observed",
      user: ownerEm.getReference(User, owner.id),
      payload: { note: "seeded" },
      occurredAt: now,
      recordedAt: now,
      explanation: opts.explanation ?? null,
    } as never);
    await ownerEm.flush();
    return event.id;
  });
}

test("listEvents: fans out across an AccountAccess grant and decrypts payload/explanation", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "evgranter", password: "evgranter-pw-1" });
    const grantee = await makeUser(orm, { username: "evgrantee", password: "evgrantee-pw-1" });
    const unrelated = await makeUser(orm, { username: "evunrel", password: "evunrel-pw-1" });

    await seedEvent(orm, owner, { explanation: "owner event" });
    await seedEvent(orm, grantee, { explanation: "grantee event" });
    await seedEvent(orm, unrelated, { explanation: "unrelated event" });

    const grantEm = orm.em.fork();
    grantEm.create(AccountAccess, {
      ownerUser: grantEm.getReference(User, owner.id),
      granteeUser: grantEm.getReference(User, grantee.id),
      resourceGroup: "events",
      level: "R",
      grantedAt: new Date(),
    });
    await grantEm.flush();

    const app = buildApp(orm);
    const cookies = await login(app, "evgrantee", "evgrantee-pw-1");
    const res = await request(app, { method: "GET", path: "/api/v1/events", cookies });
    assert.equal(res.status, 200);
    const explanations = (res.body as { explanation: string }[]).map((e) => e.explanation).sort();
    assert.deepEqual(explanations, ["grantee event", "owner event"]);
  } finally {
    await orm.close();
  }
});

test("getEvent: an event outside the caller's scope 404s (not 403)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "evowner1", password: "evowner1-pw-1" });
    const stranger = await makeUser(orm, { username: "evstranger", password: "evstranger-pw-1" });
    const eventId = await seedEvent(orm, owner);

    const app = buildApp(orm);
    const cookies = await login(app, "evstranger", "evstranger-pw-1");
    const res = await request(app, { method: "GET", path: `/api/v1/events/${eventId}`, cookies });
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, { detail: { error: "not_found" } });
  } finally {
    await orm.close();
  }
});

test("getEvent: the owner can read their own event, decrypted fields round-trip", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "evowner2", password: "evowner2-pw-1" });
    const eventId = await seedEvent(orm, owner, { explanation: "round trip check" });

    const app = buildApp(orm);
    const cookies = await login(app, "evowner2", "evowner2-pw-1");
    const res = await request(app, { method: "GET", path: `/api/v1/events/${eventId}`, cookies });
    assert.equal(res.status, 200);
    const body = res.body as { id: string; explanation: string; payload: { note: string } };
    assert.equal(body.id, eventId);
    assert.equal(body.explanation, "round trip check");
    assert.equal(body.payload.note, "seeded");
  } finally {
    await orm.close();
  }
});
