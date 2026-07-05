import type { BaseProviderAuth } from "./auth/base.js";
import type {
  AccountData,
  BalanceData,
  CardData,
  DirectDebitData,
  PendingTransactionData,
  ProviderConnectionContext,
  StandingOrderData,
  TransactionData,
} from "./types.js";

/**
 * Node port of `manifold.providers.base.BaseProvider`. An interface + a `DefaultProvider` abstract
 * base (Python's default method bodies) rather than a single abstract class, since TypeScript
 * abstract classes can't declare `static`-like class fields (`provider_type`, `display_name`, ...)
 * the way Python class attributes can -- concrete providers set these as instance readonly fields
 * instead, read the same way (`provider.providerType`) at every call site (`registry.ts`,
 * `providers/index.ts`).
 */
export interface Provider {
  readonly providerType: string;
  readonly displayName: string;
  readonly authKind: string;
  readonly supportsPending: boolean;
  readonly supportsDirectDebits: boolean;
  readonly supportsCards: boolean;
  readonly supportsStandingOrders: boolean;
  auth: BaseProviderAuth;

  getAuthUrl(context: ProviderConnectionContext): Promise<string | null>;
  exchangeCode(
    context: ProviderConnectionContext,
    params: { code: string; state?: string | null },
  ): Promise<Record<string, unknown>>;
  refreshIfNeeded(context: ProviderConnectionContext): Promise<Record<string, unknown>>;
  isConnectionValid(context: ProviderConnectionContext): Promise<boolean>;

  getAccounts(context: ProviderConnectionContext): Promise<AccountData[]>;
  getBalances(context: ProviderConnectionContext, accounts: AccountData[]): Promise<BalanceData[]>;
  getTransactions(
    context: ProviderConnectionContext,
    account: AccountData,
  ): Promise<TransactionData[]>;
  getPendingTransactions(
    context: ProviderConnectionContext,
    account: AccountData,
  ): Promise<PendingTransactionData[]>;
  getCards(context: ProviderConnectionContext): Promise<CardData[]>;
  getDirectDebits(
    context: ProviderConnectionContext,
    account: AccountData,
  ): Promise<DirectDebitData[]>;
  getStandingOrders(
    context: ProviderConnectionContext,
    account: AccountData,
  ): Promise<StandingOrderData[]>;
}

export abstract class DefaultProvider implements Provider {
  abstract readonly providerType: string;
  abstract readonly displayName: string;
  readonly authKind: string = "oauth";
  readonly supportsPending: boolean = false;
  readonly supportsDirectDebits: boolean = false;
  readonly supportsCards: boolean = false;
  readonly supportsStandingOrders: boolean = false;
  abstract auth: BaseProviderAuth;

  async getAuthUrl(context: ProviderConnectionContext): Promise<string | null> {
    return this.auth.getAuthUrl(context);
  }

  async exchangeCode(
    context: ProviderConnectionContext,
    params: { code: string; state?: string | null },
  ): Promise<Record<string, unknown>> {
    return this.auth.exchangeCode(context, params);
  }

  async refreshIfNeeded(context: ProviderConnectionContext): Promise<Record<string, unknown>> {
    return this.auth.refreshIfNeeded(context);
  }

  async isConnectionValid(context: ProviderConnectionContext): Promise<boolean> {
    return this.auth.isValid(context);
  }

  abstract getAccounts(context: ProviderConnectionContext): Promise<AccountData[]>;
  abstract getBalances(
    context: ProviderConnectionContext,
    accounts: AccountData[],
  ): Promise<BalanceData[]>;
  abstract getTransactions(
    context: ProviderConnectionContext,
    account: AccountData,
  ): Promise<TransactionData[]>;

  async getPendingTransactions(
    _context: ProviderConnectionContext,
    _account: AccountData,
  ): Promise<PendingTransactionData[]> {
    return [];
  }

  async getCards(_context: ProviderConnectionContext): Promise<CardData[]> {
    return [];
  }

  async getDirectDebits(
    _context: ProviderConnectionContext,
    _account: AccountData,
  ): Promise<DirectDebitData[]> {
    return [];
  }

  async getStandingOrders(
    _context: ProviderConnectionContext,
    _account: AccountData,
  ): Promise<StandingOrderData[]> {
    return [];
  }
}
