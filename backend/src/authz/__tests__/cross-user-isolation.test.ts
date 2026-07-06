import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as age from "age-encryption";
import { createInMemorySqliteDb, type SqliteDb } from "../../db/sqlite-client.js";
import { user, account } from "../../../drizzle/schema.sqlite.js";
import { AgeKeyfileProvider } from "../../crypto/providers/age-keyfile.js";
import { createWrappedDek, unwrapDek } from "../../crypto/dek.js";
import { insertTransaction, getTransactionById } from "../../repositories/transactions.repo.js";
import { resolveScope } from "../grant-scope-resolver.js";

/**
 * Proves the enforcement idiom every v0 data route (Milestone 4) must
 * follow: resolve the actor's scope, then only serve a resource whose
 * owning `user_id` is in `scope.ownerIds`. resolveScope() itself is
 * unit-tested in grant-scope-resolver.test.ts; this test exercises it
 * against real seeded rows for two distinct users, through the same
 * repository layer the real routes use — this is the harness Milestone 4
 * extends onto the actual `/transactions`, `/accounts`, `/connections`
 * route handlers.
 */
async function getTransactionScoped(
  db: SqliteDb,
  actor: { id: string },
  transactionOwnerId: string,
  dek: Buffer,
  transactionId: string,
) {
  const scope = resolveScope(actor, "transactions", "read");
  if (!scope.ownerIds.includes(transactionOwnerId)) return null;
  return getTransactionById(db, dek, transactionId);
}

let ctx: ReturnType<typeof createInMemorySqliteDb>;
let db: SqliteDb;

beforeEach(() => {
  ctx = createInMemorySqliteDb();
  db = ctx.db;
});
afterEach(() => ctx.close());

describe("cross-user isolation (Milestone 3 harness, extended by Milestone 4's real routes)", () => {
  it("user A's session cannot read user B's transaction via the scoped accessor", async () => {
    const identity = await age.generateIdentity();
    const provider = AgeKeyfileProvider.fromIdentity(identity);

    const recordA = await createWrappedDek(provider);
    const recordB = await createWrappedDek(provider);
    const dekB = await unwrapDek(provider, recordB);

    await db.insert(user).values([
      {
        id: "userA",
        name: "User A",
        email: "a@example.com",
        password_hash: null,
        is_admin: false,
        is_active: true,
        dek_ciphertext: recordA.dekCiphertext,
        dek_wrap_version: recordA.dekWrapVersion,
        created_at: new Date().toISOString(),
      },
      {
        id: "userB",
        name: "User B",
        email: "b@example.com",
        password_hash: null,
        is_admin: false,
        is_active: true,
        dek_ciphertext: recordB.dekCiphertext,
        dek_wrap_version: recordB.dekWrapVersion,
        created_at: new Date().toISOString(),
      },
    ]);
    await db.insert(account).values({
      id: "acctB",
      user_id: "userB",
      name: "B's Account",
      type: "current",
      currency: "GBP",
      status: "connected",
      created_at: new Date().toISOString(),
    });

    const txId = randomUUID();
    await insertTransaction(db, dekB, {
      id: txId,
      account_id: "acctB",
      provider_ref: "ref-1",
      posted_at: new Date().toISOString(),
      merchant: "Secret Merchant",
      description: null,
      amount: -10,
      currency: "GBP",
      category: null,
      status: "SETTLED",
      raw_payload: null,
      created_at: new Date().toISOString(),
    });

    // User A's session, scoped against user B's data — must be blocked.
    const blocked = await getTransactionScoped(db, { id: "userA" }, "userB", dekB, txId);
    expect(blocked).toBeNull();

    // User B's own session — same accessor, must succeed.
    const allowed = await getTransactionScoped(db, { id: "userB" }, "userB", dekB, txId);
    expect(allowed?.merchant).toBe("Secret Merchant");
  });
});
