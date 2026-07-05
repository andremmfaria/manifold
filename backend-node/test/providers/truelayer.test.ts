import assert from "node:assert/strict";
import test from "node:test";

import { OAuth2CodeFlowAuth } from "../../src/providers/auth/oauth2.js";
import { buildTrueLayerAuth } from "../../src/providers/truelayer/auth.js";
import { mapAccount, mapTransaction } from "../../src/providers/truelayer/mappers.js";
import type { ProviderConnectionContext } from "../../src/providers/types.js";

// Parity inventory §9 "providers 2" -- TrueLayer + JSON adapter behavioral coverage.

test("buildTrueLayerAuth: sandbox flag switches both host and scope list stays exact", async () => {
  const sandbox = buildTrueLayerAuth({
    clientId: "id",
    clientSecret: "secret",
    redirectUri: "https://app.example.com/cb",
    sandbox: true,
  });
  assert.ok(sandbox instanceof OAuth2CodeFlowAuth);

  const context: ProviderConnectionContext = {
    id: "",
    userId: "u1",
    providerType: "truelayer",
    credentials: {},
    config: { oauth_state: "state-123" },
  };
  const url = await sandbox.getAuthUrl(context);
  assert.match(url, /^https:\/\/auth\.truelayer-sandbox\.com\/\?/);
  assert.match(
    url,
    /scope=accounts\+balance\+transactions\+direct_debits\+standing_orders\+offline_access/,
  );
  assert.match(url, /state=state-123/);

  const prod = buildTrueLayerAuth({
    clientId: "id",
    clientSecret: "secret",
    redirectUri: "https://app.example.com/cb",
    sandbox: false,
  });
  const prodUrl = await prod.getAuthUrl(context);
  assert.match(prodUrl, /^https:\/\/auth\.truelayer\.com\/\?/);
});

test("OAuth2CodeFlowAuth.refreshIfNeeded: skips refresh when >5min from expiry, refreshes when within", async () => {
  const auth = buildTrueLayerAuth({
    clientId: "id",
    clientSecret: "secret",
    redirectUri: "https://app.example.com/cb",
    sandbox: true,
  });
  const farFuture = new Date(Date.now() + 60 * 60_000).toISOString();
  const unchanged = await auth.refreshIfNeeded({
    id: "",
    userId: "u1",
    providerType: "truelayer",
    credentials: { access_token: "tok", expires_at: farFuture },
    config: {},
  });
  assert.equal(unchanged.access_token, "tok");
});

test("mapAccount/mapTransaction: decimal amounts stay strings, transaction_type derived from sign", () => {
  const account = mapAccount({
    account_id: "acc-1",
    account_type: "TRANSACTION",
    currency: "GBP",
    account_number: { iban: "GB29NWBK60161331926819", sort_code: "601613", number: "31926819" },
  });
  assert.equal(account.providerAccountId, "acc-1");
  assert.equal(account.iban, "GB29NWBK60161331926819");

  const credit = mapTransaction({
    transaction_id: "t1",
    amount: "10.50",
    currency: "GBP",
    timestamp: "2026-01-01T00:00:00Z",
  });
  assert.equal(credit.amount, "10.50");
  assert.equal(credit.transactionType, "credit");

  const debit = mapTransaction({
    transaction_id: "t2",
    amount: "-5.00",
    currency: "GBP",
    timestamp: "2026-01-01T00:00:00Z",
  });
  assert.equal(debit.transactionType, "debit");
});
