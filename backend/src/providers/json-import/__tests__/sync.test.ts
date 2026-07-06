import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as age from "age-encryption";
import { createInMemorySqliteDb, type SqliteDb } from "../../../db/sqlite-client.js";
import { user } from "../../../../drizzle/schema.sqlite.js";
import { AgeKeyfileProvider } from "../../../crypto/providers/age-keyfile.js";
import { createWrappedDek, unwrapDek } from "../../../crypto/dek.js";
import { insertConnection, getConnectionById } from "../../../repositories/connections.repo.js";
import { listAccountsByUser } from "../../../repositories/accounts.repo.js";
import { listTransactionsScoped } from "../../../repositories/transactions.repo.js";
import { getBalanceSnapshotsByAccount } from "../../../repositories/balance-snapshots.repo.js";
import { jsonImportProvider } from "../index.js";

const FIXTURE = {
  accounts: [
    { external_id: "acc-checking", name: "Checking", type: "current", currency: "GBP" },
    { external_id: "acc-savings", name: "Savings", type: "savings", currency: "GBP" },
  ],
  transactions: [
    {
      external_id: "tx-1",
      account_external_id: "acc-checking",
      posted_at: "2026-07-01T09:00:00.000Z",
      merchant: "Tesco Stores",
      description: "Weekly shop",
      amount: -45.5,
      currency: "GBP",
      category: "groceries",
      status: "SETTLED",
    },
    {
      external_id: "tx-2",
      account_external_id: "acc-checking",
      posted_at: "2026-07-02T09:00:00.000Z",
      merchant: "Employer Ltd",
      description: "Salary",
      amount: 2500,
      currency: "GBP",
      status: "SETTLED",
    },
    {
      external_id: "tx-3",
      account_external_id: "acc-savings",
      posted_at: "2026-07-02T10:00:00.000Z",
      merchant: "Internal transfer",
      description: "To savings",
      amount: 100,
      currency: "GBP",
      status: "SETTLED",
    },
  ],
};

let ctx: ReturnType<typeof createInMemorySqliteDb>;
let db: SqliteDb;
let dek: Buffer;
let connectionId: string;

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
    is_admin: false,
    is_active: true,
    dek_ciphertext: record.dekCiphertext,
    dek_wrap_version: record.dekWrapVersion,
    created_at: new Date().toISOString(),
  });

  connectionId = "conn-1";
  await insertConnection(db, dek, {
    id: connectionId,
    user_id: "u1",
    provider: "json_import",
    display_name: "Test Import",
    status: "connected",
    credentials: JSON.stringify({
      kind: "file",
      filename: "fixture.json",
      content_base64: Buffer.from(JSON.stringify(FIXTURE), "utf8").toString("base64"),
    }),
    consent_scopes: [],
    created_at: new Date().toISOString(),
    last_sync_at: null,
  });
});

afterEach(() => ctx.close());

describe("jsonImportProvider.sync", () => {
  it("derives Account/BalanceSnapshot/Transaction rows from the imported payload", async () => {
    const outcome = await jsonImportProvider.sync(connectionId, { db, dek });
    expect(outcome.recordsFetched).toBe(3);

    const accounts = await listAccountsByUser(db, "u1");
    expect(accounts).toHaveLength(2);

    const checking = accounts.find((a) => a.name === "Checking")!;
    const savings = accounts.find((a) => a.name === "Savings")!;

    const checkingTxs = await listTransactionsScoped(db, dek, { accountIds: [checking.id] });
    expect(checkingTxs).toHaveLength(2);
    expect(checkingTxs.map((t) => t.merchant).sort()).toEqual(["Employer Ltd", "Tesco Stores"]);

    const savingsTxs = await listTransactionsScoped(db, dek, { accountIds: [savings.id] });
    expect(savingsTxs).toHaveLength(1);

    const checkingBalances = await getBalanceSnapshotsByAccount(db, dek, checking.id);
    expect(checkingBalances).toHaveLength(1);
    expect(checkingBalances[0]!.balance).toBeCloseTo(-45.5 + 2500, 5);

    const savingsBalances = await getBalanceSnapshotsByAccount(db, dek, savings.id);
    expect(savingsBalances[0]!.balance).toBeCloseTo(100, 5);
  });

  it("re-running sync-now on identical input produces no duplicate Transaction rows", async () => {
    await jsonImportProvider.sync(connectionId, { db, dek });
    await jsonImportProvider.sync(connectionId, { db, dek });

    const accounts = await listAccountsByUser(db, "u1");
    // Still exactly 2 accounts — re-sync reuses the existing ProviderAccountLink, doesn't duplicate.
    expect(accounts).toHaveLength(2);

    const allAccountIds = accounts.map((a) => a.id);
    const allTxs = await listTransactionsScoped(db, dek, { accountIds: allAccountIds });
    // Still exactly 3 transactions, not 6 — upsert on (account_id, provider_ref) held.
    expect(allTxs).toHaveLength(3);
  });

  it("throws when a transaction references an account not in the payload", async () => {
    const badFixture = {
      accounts: [{ external_id: "acc-only", name: "Only", type: "current", currency: "GBP" }],
      transactions: [
        {
          external_id: "tx-x",
          account_external_id: "does-not-exist",
          posted_at: "2026-07-01T00:00:00.000Z",
          merchant: "X",
          description: "X",
          amount: 1,
          currency: "GBP",
          status: "SETTLED",
        },
      ],
    };
    await insertConnection(db, dek, {
      id: "conn-bad",
      user_id: "u1",
      provider: "json_import",
      display_name: "Bad Import",
      status: "connected",
      credentials: JSON.stringify({
        kind: "file",
        filename: "bad.json",
        content_base64: Buffer.from(JSON.stringify(badFixture), "utf8").toString("base64"),
      }),
      consent_scopes: [],
      created_at: new Date().toISOString(),
      last_sync_at: null,
    });

    await expect(jsonImportProvider.sync("conn-bad", { db, dek })).rejects.toThrow();
  });

  it("rejects a malformed payload before any write (ajv validation)", async () => {
    await insertConnection(db, dek, {
      id: "conn-malformed",
      user_id: "u1",
      provider: "json_import",
      display_name: "Malformed Import",
      status: "connected",
      credentials: JSON.stringify({
        kind: "file",
        filename: "malformed.json",
        content_base64: Buffer.from(
          JSON.stringify({ accounts: [], transactions: [{ amount: "not-a-number" }] }),
          "utf8",
        ).toString("base64"),
      }),
      consent_scopes: [],
      created_at: new Date().toISOString(),
      last_sync_at: null,
    });

    await expect(jsonImportProvider.sync("conn-malformed", { db, dek })).rejects.toThrow();
    const accountsAfter = await listAccountsByUser(db, "u1");
    expect(accountsAfter).toHaveLength(0);
  });

  it("connection.credentials is never stored as plaintext-visible JSON of the raw fixture merchant strings", async () => {
    const conn = await getConnectionById(db, dek, connectionId);
    expect(conn?.credentials).toContain("content_base64");
    // The base64-encoded fixture inside credentials is opaque, not searchable plaintext —
    // the merchant string itself must not appear verbatim in the *encrypted at-rest* column.
    const { connection } = await import("../../../../drizzle/schema.sqlite.js");
    const { eq } = await import("drizzle-orm");
    const [raw] = await db.select().from(connection).where(eq(connection.id, connectionId));
    const storedCiphertext = (raw as Record<string, unknown>).credentials_ciphertext as string;
    expect(storedCiphertext).not.toContain("Tesco Stores");
  });
});
