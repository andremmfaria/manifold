import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as age from "age-encryption";
import { eq } from "drizzle-orm";
import { createInMemorySqliteDb, type SqliteDb } from "../../db/sqlite-client.js";
import { user, account, connection as connectionTable } from "../../../drizzle/schema.sqlite.js";
import { AgeKeyfileProvider } from "../providers/age-keyfile.js";
import { createWrappedDek, unwrapDek } from "../dek.js";
import {
  insertTransaction,
  getTransactionById,
  getRawTransactionRowForTest,
} from "../../repositories/transactions.repo.js";
import {
  insertBalanceSnapshot,
  getBalanceSnapshotsByAccount,
} from "../../repositories/balance-snapshots.repo.js";
import { insertConnection, getConnectionById } from "../../repositories/connections.repo.js";
import {
  insertInstanceSettings,
  getInstanceSettings,
  SINGLETON_ID,
} from "../../repositories/instance-settings.repo.js";

/**
 * Definitive §8 v0 ciphertext-field round-trip suite (Milestone 2, task 8):
 * for every field on the list, write fixture -> persist via repo -> read
 * back via repo -> assert plaintext equality; separately assert the raw
 * stored bytes are never plaintext-equal to the fixture (and don't even
 * contain it as a substring).
 */

let ctx: ReturnType<typeof createInMemorySqliteDb>;
let db: SqliteDb;
let dek: Buffer;

beforeEach(async () => {
  ctx = createInMemorySqliteDb();
  db = ctx.db;
  const identity = await age.generateIdentity();
  const provider = AgeKeyfileProvider.fromIdentity(identity);
  const record = await createWrappedDek(provider);
  dek = await unwrapDek(provider, record);

  await db.insert(user).values({
    id: "u1",
    name: "Test User",
    email: "test@example.com",
    password_hash: null,
    is_admin: true,
    is_active: true,
    dek_ciphertext: record.dekCiphertext,
    dek_wrap_version: record.dekWrapVersion,
    created_at: new Date().toISOString(),
  });
});

afterEach(() => {
  ctx.close();
});

describe("Transaction.merchant / description / amount / raw_payload_ciphertext", () => {
  it("round-trips exactly and never stores plaintext", async () => {
    await db.insert(connectionTable).values({
      id: "c1",
      user_id: "u1",
      provider: "json_import",
      display_name: "Test Import",
      status: "connected",
      credentials_ciphertext: null,
      consent_scopes_json: "[]",
      created_at: new Date().toISOString(),
      last_sync_at: null,
    });
    await db.insert(account).values({
      id: "a1",
      user_id: "u1",
      name: "Current Account",
      type: "current",
      currency: "GBP",
      status: "connected",
      created_at: new Date().toISOString(),
    });

    const fixture = {
      id: randomUUID(),
      account_id: "a1",
      provider_ref: "ext-tx-001",
      posted_at: "2026-07-01T00:00:00.000Z",
      merchant: "Tesco Stores 3847",
      description: "Weekly groceries — card ending 4432",
      amount: -54.21,
      currency: "GBP",
      category: "groceries",
      status: "SETTLED" as const,
      raw_payload: JSON.stringify({ ref: "ext-tx-001", provider_note: "raw provider payload" }),
      created_at: new Date().toISOString(),
    };

    await insertTransaction(db, dek, fixture);

    const read = await getTransactionById(db, dek, fixture.id);
    expect(read).toEqual(fixture);

    const raw = await getRawTransactionRowForTest(db, fixture.id);
    expect(raw).toBeDefined();
    for (const [field, plaintext] of [
      ["merchant_ciphertext", fixture.merchant],
      ["description_ciphertext", fixture.description],
      ["amount_ciphertext", String(fixture.amount)],
      ["raw_payload_ciphertext", fixture.raw_payload],
    ] as const) {
      const stored = raw![field] as string;
      expect(stored).not.toBe(plaintext);
      expect(stored).not.toContain(plaintext);
    }
  });
});

describe("BalanceSnapshot.balance", () => {
  it("round-trips exactly and never stores plaintext", async () => {
    await db.insert(account).values({
      id: "a2",
      user_id: "u1",
      name: "Savings",
      type: "savings",
      currency: "GBP",
      status: "connected",
      created_at: new Date().toISOString(),
    });

    const fixture = {
      id: randomUUID(),
      account_id: "a2",
      balance: 12345.67,
      currency: "GBP",
      as_of: "2026-07-01T00:00:00.000Z",
      sync_run_id: null,
    };
    await insertBalanceSnapshot(db, dek, fixture);

    const [read] = await getBalanceSnapshotsByAccount(db, dek, "a2");
    expect(read).toEqual(fixture);

    const { balanceSnapshot } = await import("../../../drizzle/schema.sqlite.js");
    const [raw] = await db.select().from(balanceSnapshot).where(eq(balanceSnapshot.id, fixture.id));
    const stored = (raw as Record<string, unknown>).balance_ciphertext as string;
    expect(stored).not.toBe(String(fixture.balance));
    expect(stored).not.toContain(String(fixture.balance));
  });
});

describe("Connection.credentials_ciphertext", () => {
  it("round-trips exactly and never stores plaintext", async () => {
    const fixture = {
      id: randomUUID(),
      user_id: "u1",
      provider: "truelayer" as const,
      display_name: "Revolut",
      status: "connected" as const,
      credentials: JSON.stringify({ access_token: "shh-super-secret-token", refresh_token: "r2" }),
      consent_scopes: ["accounts:read", "transactions:read"],
      created_at: new Date().toISOString(),
      last_sync_at: null,
    };
    await insertConnection(db, dek, fixture);

    const read = await getConnectionById(db, dek, fixture.id);
    expect(read).toEqual(fixture);

    const [raw] = await db.select().from(connectionTable).where(eq(connectionTable.id, fixture.id));
    const stored = (raw as Record<string, unknown>).credentials_ciphertext as string;
    expect(stored).not.toBe(fixture.credentials);
    expect(stored).not.toContain("shh-super-secret-token");
  });
});

describe("InstanceSettings.provider_credentials", () => {
  it("round-trips exactly and never stores plaintext", async () => {
    const fixture = {
      id: SINGLETON_ID,
      instance_name: "Rivera Household",
      session_idle_timeout_minutes: 30,
      password_policy: { min_length: 12 },
      provider_credentials: {
        truelayer: { client_id: "client-abc", client_secret: "super-secret-client-secret" },
      },
      bootstrapped_at: new Date().toISOString(),
      dek_ciphertext: null,
      dek_wrap_version: null,
      dek,
    };
    await insertInstanceSettings(db, fixture);

    const read = await getInstanceSettings(db, dek);
    expect(read?.provider_credentials).toEqual(fixture.provider_credentials);

    const { instanceSettings } = await import("../../../drizzle/schema.sqlite.js");
    const [raw] = await db
      .select()
      .from(instanceSettings)
      .where(eq(instanceSettings.id, SINGLETON_ID));
    const stored = (raw as Record<string, unknown>).provider_credentials_ciphertext as string;
    expect(stored).not.toContain("super-secret-client-secret");
  });
});
