import { DefaultProvider } from "../base.js";
import { ProviderAuthError } from "../exceptions.js";
import type {
  AccountData,
  BalanceData,
  CardData,
  DirectDebitData,
  PendingTransactionData,
  ProviderConnectionContext,
  StandingOrderData,
  TransactionData,
} from "../types.js";
import { buildTrueLayerAuth, trueLayerSettingsFromEnv } from "./auth.js";
import { TrueLayerClient } from "./client.js";
import {
  mapAccount,
  mapBalance,
  mapCard,
  mapDirectDebit,
  mapPendingTransaction,
  mapStandingOrder,
  mapTransaction,
} from "./mappers.js";

/** Node port of `manifold.providers.truelayer.adapter.TrueLayerProvider`. Every `get*` method
 *  re-runs `refreshIfNeeded` via its own `_client()` call, exactly mirroring the Python source's
 *  (slightly redundant, since `sync_engine.py` already calls `refresh_if_needed` once up front)
 *  structure -- ported as-is rather than "simplified" out, since the redundancy is harmless
 *  (idempotent refresh check) and this phase's mandate is exact parity, not gratuitous cleanup. */
export class TrueLayerProvider extends DefaultProvider {
  readonly providerType = "truelayer";
  readonly displayName = "TrueLayer";
  override readonly supportsPending = true;
  override readonly supportsDirectDebits = true;
  override readonly supportsCards = true;
  override readonly supportsStandingOrders = true;
  auth = buildTrueLayerAuth(trueLayerSettingsFromEnv());
  private readonly sandbox = trueLayerSettingsFromEnv().sandbox;

  /** Phase I.10: configured only if BOTH client id and secret are actually set -- matches
   *  `auth.ts::trueLayerSettingsFromEnv`'s own `?? ""` fallback (an unset env var reads back as
   *  an empty string, not `undefined`, so this checks for non-empty rather than presence). */
  override isConfigured(): boolean {
    const settings = trueLayerSettingsFromEnv();
    return settings.clientId !== "" && settings.clientSecret !== "";
  }

  private async client(context: ProviderConnectionContext): Promise<TrueLayerClient> {
    const credentials = await this.refreshIfNeeded(context);
    const accessToken = String(credentials.access_token ?? "");
    if (!accessToken) {
      throw new ProviderAuthError();
    }
    return new TrueLayerClient(accessToken, this.sandbox);
  }

  async getAccounts(context: ProviderConnectionContext): Promise<AccountData[]> {
    const client = await this.client(context);
    const payload = await client.get("/data/v1/accounts");
    return ((payload.results as Record<string, unknown>[]) ?? []).map(mapAccount);
  }

  async getBalances(
    context: ProviderConnectionContext,
    accounts: AccountData[],
  ): Promise<BalanceData[]> {
    const client = await this.client(context);
    const items: BalanceData[] = [];
    for (const account of accounts) {
      const payload = await client.get(`/data/v1/accounts/${account.providerAccountId}/balance`);
      for (const row of (payload.results as Record<string, unknown>[]) ?? []) {
        items.push(mapBalance(account.providerAccountId, row));
      }
    }
    return items;
  }

  async getTransactions(
    context: ProviderConnectionContext,
    account: AccountData,
  ): Promise<TransactionData[]> {
    const client = await this.client(context);
    const payload = await client.get(`/data/v1/accounts/${account.providerAccountId}/transactions`);
    return ((payload.results as Record<string, unknown>[]) ?? []).map(mapTransaction);
  }

  override async getPendingTransactions(
    context: ProviderConnectionContext,
    account: AccountData,
  ): Promise<PendingTransactionData[]> {
    const client = await this.client(context);
    const payload = await client.get(
      `/data/v1/accounts/${account.providerAccountId}/transactions/pending`,
    );
    return ((payload.results as Record<string, unknown>[]) ?? []).map(mapPendingTransaction);
  }

  override async getCards(context: ProviderConnectionContext): Promise<CardData[]> {
    const client = await this.client(context);
    const payload = await client.get("/data/v1/cards");
    return ((payload.results as Record<string, unknown>[]) ?? []).map(mapCard);
  }

  override async getDirectDebits(
    context: ProviderConnectionContext,
    account: AccountData,
  ): Promise<DirectDebitData[]> {
    const client = await this.client(context);
    const payload = await client.get(
      `/data/v1/accounts/${account.providerAccountId}/direct_debits`,
    );
    return ((payload.results as Record<string, unknown>[]) ?? []).map(mapDirectDebit);
  }

  override async getStandingOrders(
    context: ProviderConnectionContext,
    account: AccountData,
  ): Promise<StandingOrderData[]> {
    const client = await this.client(context);
    const payload = await client.get(
      `/data/v1/accounts/${account.providerAccountId}/standing_orders`,
    );
    return ((payload.results as Record<string, unknown>[]) ?? []).map(mapStandingOrder);
  }
}
