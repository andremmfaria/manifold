import { randomUUID } from "node:crypto";
import type { Provider, SyncContext, SyncOutcome } from "../registry.js";
import { getConnectionById } from "../../repositories/connections.repo.js";
import {
  getLinkByConnectionAndRef,
  insertProviderAccountLink,
} from "../../repositories/provider-account-links.repo.js";
import { insertAccount, getAccountById } from "../../repositories/accounts.repo.js";
import { upsertTransaction } from "../../repositories/transactions.repo.js";
import { insertBalanceSnapshot } from "../../repositories/balance-snapshots.repo.js";
import { validateJsonImportPayload, type JsonImportPayload } from "./schema.js";

export class JsonImportValidationError extends Error {
  constructor(public readonly fieldErrors: { field: string; message: string }[]) {
    super("json_import payload failed schema validation.");
    this.name = "JsonImportValidationError";
  }
}

interface JsonImportSourceFile {
  kind: "file";
  filename: string;
  content_base64: string;
}
interface JsonImportSourceUrl {
  kind: "url";
  url: string;
  auth?: {
    kind: "none" | "basic" | "bearer";
    username?: string;
    password?: string;
    token?: string;
  };
}
type JsonImportSource = JsonImportSourceFile | JsonImportSourceUrl;

async function resolveRawPayload(source: JsonImportSource): Promise<unknown> {
  if (source.kind === "file") {
    const json = Buffer.from(source.content_base64, "base64").toString("utf8");
    return JSON.parse(json);
  }

  const headers: Record<string, string> = {};
  if (source.auth?.kind === "basic" && source.auth.username) {
    const token = Buffer.from(`${source.auth.username}:${source.auth.password ?? ""}`).toString(
      "base64",
    );
    headers.Authorization = `Basic ${token}`;
  } else if (source.auth?.kind === "bearer" && source.auth.token) {
    headers.Authorization = `Bearer ${source.auth.token}`;
  }
  const res = await fetch(source.url, { headers });
  if (!res.ok) throw new Error(`json_import URL fetch failed: HTTP ${res.status}`);
  return res.json();
}

async function normalizeAndPersist(
  ctx: SyncContext,
  connectionId: string,
  userId: string,
  payload: JsonImportPayload,
): Promise<SyncOutcome> {
  const now = new Date().toISOString();

  // Account/ProviderAccountLink derivation — one canonical Account per
  // distinct account_external_id (system-design.md §4/§9): idempotent
  // across re-syncs via the (connection_id, provider_account_ref) link.
  const accountIdByExternalId = new Map<string, string>();
  for (const importAccount of payload.accounts) {
    const existingLink = await getLinkByConnectionAndRef(
      ctx.db,
      connectionId,
      importAccount.external_id,
    );
    if (existingLink) {
      accountIdByExternalId.set(importAccount.external_id, existingLink.account_id);
      continue;
    }

    const accountId = randomUUID();
    await insertAccount(ctx.db, {
      id: accountId,
      user_id: userId,
      name: importAccount.name,
      type: importAccount.type,
      currency: importAccount.currency,
      status: "connected",
      created_at: now,
    });
    await insertProviderAccountLink(ctx.db, {
      id: randomUUID(),
      account_id: accountId,
      connection_id: connectionId,
      provider_account_ref: importAccount.external_id,
      masked_identifier: null,
      first_seen_at: now,
    });
    accountIdByExternalId.set(importAccount.external_id, accountId);
  }

  // Transactions — upsert on (account_id, provider_ref) for sync idempotency.
  const runningBalanceByAccount = new Map<string, number>();
  for (const importTx of payload.transactions) {
    const accountId = accountIdByExternalId.get(importTx.account_external_id);
    if (!accountId) {
      throw new JsonImportValidationError([
        {
          field: `transactions[].account_external_id`,
          message: `references unknown account "${importTx.account_external_id}" (not present in payload.accounts)`,
        },
      ]);
    }
    await upsertTransaction(ctx.db, ctx.dek, {
      id: randomUUID(),
      account_id: accountId,
      provider_ref: importTx.external_id,
      posted_at: importTx.posted_at,
      merchant: importTx.merchant,
      description: importTx.description,
      amount: importTx.amount,
      currency: importTx.currency,
      category: importTx.category ?? null,
      status: importTx.status,
      raw_payload: JSON.stringify(importTx),
      created_at: now,
    });
    runningBalanceByAccount.set(
      accountId,
      (runningBalanceByAccount.get(accountId) ?? 0) + importTx.amount,
    );
  }

  // BalanceSnapshot — derived from imported transactions, not fetched
  // separately (system-design.md §9: "Accounts and balances for a
  // JSON-import connection are derived from the imported transactions").
  for (const [accountId, balance] of runningBalanceByAccount.entries()) {
    const acct = await getAccountById(ctx.db, accountId);
    await insertBalanceSnapshot(ctx.db, ctx.dek, {
      id: randomUUID(),
      account_id: accountId,
      balance,
      currency: acct?.currency ?? "GBP",
      as_of: now,
      sync_run_id: null,
    });
  }

  return { recordsFetched: payload.transactions.length };
}

export const jsonImportProvider: Provider = {
  id: "json_import",
  async sync(connectionId: string, ctx: SyncContext): Promise<SyncOutcome> {
    const connection = await getConnectionById(ctx.db, ctx.dek, connectionId);
    if (!connection) throw new Error(`Connection ${connectionId} not found`);
    if (!connection.credentials) throw new Error(`Connection ${connectionId} has no import source`);

    const source = JSON.parse(connection.credentials) as JsonImportSource;
    const raw = await resolveRawPayload(source);

    const result = validateJsonImportPayload(raw);
    if (!result.valid) throw new JsonImportValidationError(result.errors);

    return normalizeAndPersist(ctx, connectionId, connection.user_id, result.payload);
  },
};
