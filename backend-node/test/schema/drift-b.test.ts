import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";
import { MikroORM } from "@mikro-orm/sqlite";

import { withDekContext } from "../../src/crypto/dek-context.js";
import { EmailSuppression, EmailWebhookEvent } from "../../src/entities/instance.js";

/**
 * DRIFT B regression test (docs/schema-baseline.md, LIVE BUG in the Python backend): alembic head
 * has NO default (DB-level or ORM-level) for `email_suppression.created_at` /
 * `email_webhook_events.created_at` -- inserting either via the real Python backend against the
 * real (alembic-head) schema currently raises `NOT NULL constraint failed`
 * (`dbharness/verify_email_suppression_bug.py`, `dbharness/notes.md` §1). This port fixes it by
 * construction: `createdAt` is set at the ORM level via `onCreate`, exactly like every other
 * timestamped entity in this schema -- so inserting either entity with NO explicit `createdAt`
 * must succeed here, and the column must actually be populated (not left null).
 */
test("DRIFT B: EmailSuppression insert with no explicit createdAt succeeds and populates it at the ORM level", async () => {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [EmailSuppression],
    discovery: { warnWhenNoEntities: false },
  });
  try {
    await orm.schema.create();
    const em = orm.em.fork();

    const before = new Date();
    const suppression = em.create(EmailSuppression, {
      addressHmac: Buffer.alloc(32, 0x9),
      reason: "hard_bounce",
      source: "webhook",
      // createdAt deliberately omitted.
    });
    await em.flush();
    const after = new Date();

    assert.ok(
      suppression.createdAt instanceof Date,
      "createdAt must be populated, not null/undefined",
    );
    assert.ok(suppression.createdAt.getTime() >= before.getTime() - 1000);
    assert.ok(suppression.createdAt.getTime() <= after.getTime() + 1000);

    // Confirm it round-trips from a fresh read too (not just the in-memory object).
    const em2 = orm.em.fork();
    const reloaded = await em2.findOneOrFail(EmailSuppression, { id: suppression.id });
    assert.ok(reloaded.createdAt instanceof Date);
  } finally {
    await orm.close();
  }
});

test("DRIFT B: EmailWebhookEvent insert with no explicit createdAt succeeds and populates it at the ORM level", async () => {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [EmailWebhookEvent],
    discovery: { warnWhenNoEntities: false },
  });
  try {
    await orm.schema.create();
    const em = orm.em.fork();
    const dek = Buffer.alloc(32, 0x5);

    const event = await withDekContext(dek, async () => {
      const created = em.create(EmailWebhookEvent, {
        provider: "ses",
        eventType: "bounce",
        raw: { foo: "bar" },
        // createdAt deliberately omitted.
      });
      await em.flush();
      return created;
    });

    assert.ok(event.createdAt instanceof Date, "createdAt must be populated, not null/undefined");
  } finally {
    await orm.close();
  }
});
