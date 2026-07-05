import { readFile } from "node:fs/promises";
import path from "node:path";

import { DefaultProvider } from "../base.js";
import { SyncError } from "../exceptions.js";
import type {
  AccountData,
  BalanceData,
  ProviderConnectionContext,
  TransactionData,
} from "../types.js";
import { buildJsonProviderAuth } from "./auth.js";
import { mapAccount, mapBalance, mapTransaction } from "./mappers.js";

/**
 * Node port of `manifold.providers.json_provider.adapter.JsonProvider`. `auth` is reassigned on
 * every `_fetchPayload` call from `config.auth_mode`, matching Python's own mutable-instance
 * pattern exactly -- safe here for the same reason it's safe in Python: `registry.get()` hands out
 * a brand-new instance per call, never a shared/reused one.
 */
export class JsonProvider extends DefaultProvider {
  readonly providerType = "json";
  readonly displayName = "JSON File";
  override readonly authKind = "file";
  auth = buildJsonProviderAuth(null);

  private mapping(context: ProviderConnectionContext): Record<string, unknown> {
    return (context.config.mapping as Record<string, unknown>) ?? {};
  }

  private async fetchPayload(context: ProviderConnectionContext): Promise<Record<string, unknown>> {
    this.auth = buildJsonProviderAuth(String(context.config.auth_mode ?? "none"));
    const source = String(context.config.url ?? context.config.path ?? "");
    if (!source) {
      throw new SyncError("JSON provider source missing", { errorCode: "validation_error" });
    }

    let payload: unknown;
    if (/^https?:\/\//i.test(source)) {
      const headers = await this.auth.prepareRequestHeaders(context);
      const response = await fetch(source, { headers, signal: AbortSignal.timeout(30_000) });
      if (response.status >= 400) {
        throw new SyncError("JSON provider fetch failed", {
          detail: { status_code: response.status },
        });
      }
      payload = await response.json();
    } else {
      const resolved = path.isAbsolute(source) ? source : path.join(process.cwd(), source);
      let text: string;
      try {
        text = await readFile(resolved, "utf8");
      } catch {
        throw new SyncError("JSON fixture path missing", { errorCode: "validation_error" });
      }
      payload = JSON.parse(text);
    }

    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      throw new SyncError("JSON provider payload invalid", { errorCode: "validation_error" });
    }
    return payload as Record<string, unknown>;
  }

  async getAccounts(context: ProviderConnectionContext): Promise<AccountData[]> {
    const payload = await this.fetchPayload(context);
    const mapping = this.mapping(context);
    const accounts = payload[String(mapping.accounts_path ?? "accounts")];
    if (!Array.isArray(accounts)) {
      throw new SyncError("accounts payload invalid", { errorCode: "validation_error" });
    }
    return accounts
      .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
      .map((item) => mapAccount(item, mapping));
  }

  async getBalances(
    context: ProviderConnectionContext,
    accounts: AccountData[],
  ): Promise<BalanceData[]> {
    const payload = await this.fetchPayload(context);
    const mapping = this.mapping(context);
    const balancesKey = String(mapping.balances_path ?? "balances");
    const balancesList = payload[balancesKey];
    if (Array.isArray(balancesList)) {
      return balancesList
        .filter(
          (item): item is Record<string, unknown> => typeof item === "object" && item !== null,
        )
        .map((item) => mapBalance(item, mapping));
    }
    const accountBalances = (payload.account_balances as Record<string, unknown>) ?? {};
    return accounts
      .filter((account) => accountBalances[account.providerAccountId] !== undefined)
      .map((account) =>
        mapBalance(
          {
            id: account.providerAccountId,
            balance: accountBalances[account.providerAccountId],
            currency: account.currency,
          },
          mapping,
        ),
      );
  }

  async getTransactions(
    context: ProviderConnectionContext,
    account: AccountData,
  ): Promise<TransactionData[]> {
    const payload = await this.fetchPayload(context);
    const mapping = this.mapping(context);
    const transactions = payload[String(mapping.transactions_path ?? "transactions")];
    if (!Array.isArray(transactions)) {
      throw new SyncError("transactions payload invalid", { errorCode: "validation_error" });
    }
    const accountKey = String(mapping.transaction_account_id ?? "account_id");
    const result: TransactionData[] = [];
    for (const item of transactions) {
      if (typeof item !== "object" || item === null) {
        continue;
      }
      const record = item as Record<string, unknown>;
      if (String(record[accountKey]) !== account.providerAccountId) {
        continue;
      }
      result.push(mapTransaction(record, mapping));
    }
    return result;
  }
}
