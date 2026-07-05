import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { JsonProvider } from "../../src/providers/json-provider/adapter.js";
import type { ProviderConnectionContext } from "../../src/providers/types.js";

function fixturePath(payload: unknown): string {
  const dir = mkdtempSync(path.join(tmpdir(), "manifold-json-provider-"));
  const file = path.join(dir, "fixture.json");
  writeFileSync(file, JSON.stringify(payload));
  return file;
}

test("JsonProvider: reads a local fixture path, maps accounts/balances/transactions with default field mapping", async () => {
  const file = fixturePath({
    accounts: [{ id: "acc-1", type: "current", currency: "GBP", name: "Everyday" }],
    account_balances: { "acc-1": 123.45 },
    transactions: [
      {
        account_id: "acc-1",
        txn_id: "t1",
        amount: "10.00",
        currency: "GBP",
        posted_at: "2026-01-01",
      },
      {
        account_id: "acc-2",
        txn_id: "t2",
        amount: "5.00",
        currency: "GBP",
        posted_at: "2026-01-01",
      },
    ],
  });

  const provider = new JsonProvider();
  const context: ProviderConnectionContext = {
    id: "conn-1",
    userId: "u1",
    providerType: "json",
    credentials: {},
    config: { path: file, auth_mode: "none" },
  };

  const accounts = await provider.getAccounts(context);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].providerAccountId, "acc-1");
  assert.equal(accounts[0].displayName, "Everyday");

  const balances = await provider.getBalances(context, accounts);
  assert.equal(balances.length, 1);
  assert.equal(balances[0].current, "123.45");

  const transactions = await provider.getTransactions(context, accounts[0]);
  assert.equal(
    transactions.length,
    1,
    "only the account_id-matching transaction should be returned",
  );
  assert.equal(transactions[0].providerTransactionId, "t1");
  assert.equal(transactions[0].amount, "10.00");
});

test("JsonProvider: missing source raises a validation_error SyncError", async () => {
  const provider = new JsonProvider();
  const context: ProviderConnectionContext = {
    id: "conn-1",
    userId: "u1",
    providerType: "json",
    credentials: {},
    config: {},
  };
  await assert.rejects(() => provider.getAccounts(context), /source missing/);
});
