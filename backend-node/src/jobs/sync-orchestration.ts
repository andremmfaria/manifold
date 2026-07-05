import type { EntityManager } from "@mikro-orm/core";

import { withUserDek } from "../auth/dek.js";
import { extractIdentifiers, resolveAccountIdentity } from "../domain/account-identity.js";
import {
  createQueuedSyncRun,
  markSyncRunFailed,
  markSyncRunRunning,
  markSyncRunSuccess,
  syncPendingTransactions,
  syncTransactions,
} from "../domain/sync-engine.js";
import { Account, ProviderConnection } from "../entities/accounts.js";
import { Balance, Card } from "../entities/cards.js";
import { DirectDebit, StandingOrder } from "../entities/recurring.js";
import { SyncRun } from "../entities/sync.js";
import { upsertEntity } from "../db/upsert.js";
import { ProviderAuthError, ProviderRateLimitError, SyncError } from "../providers/exceptions.js";
import { registerAllProviders, registry } from "../providers/registry.js";
import type { AccountData, ProviderConnectionContext } from "../providers/types.js";

/**
 * Node port of `manifold.domain.sync_engine.SyncEngine`'s provider-fetch orchestration
 * (`sync_connection`/`_sync_accounts`/`_sync_balances`/`_sync_cards`/`_sync_direct_debits`/
 * `_sync_standing_orders`) -- the pieces `domain/sync-engine.ts`'s own doc comment explicitly
 * deferred to Phase F ("they need `registry`/`ProviderConnectionContext`, neither of which exists
 * yet"). Reuses that module's dedup/lifecycle helpers directly rather than re-implementing them.
 *
 * Callers (the `sync_connection` BullMQ job processor, `jobs/processors.ts`) MUST already have a
 * per-owner DEK context open (via F0's `withUserDek`) before calling `performSync` -- this module
 * does not open one itself, matching every other domain module's convention in this codebase.
 */
export async function performSync(params: {
  em: EntityManager;
  connection: ProviderConnection;
  existingRunId?: string | null;
  secretKey: string;
}): Promise<SyncRun> {
  const { em, connection, secretKey } = params;
  registerAllProviders();

  const run = params.existingRunId
    ? ((await em.findOne(SyncRun, { id: params.existingRunId })) ??
      createQueuedSyncRun(em, connection))
    : createQueuedSyncRun(em, connection);
  markSyncRunRunning(run);
  await em.flush();

  try {
    const provider = registry.get(connection.providerType);
    const context: ProviderConnectionContext = {
      id: String(connection.id),
      userId: String(connection.user.id),
      providerType: connection.providerType,
      credentials: (connection.credentialsEncrypted as Record<string, unknown>) ?? {},
      config: (connection.config as Record<string, unknown>) ?? {},
    };

    const refreshed = await provider.refreshIfNeeded(context);
    if (JSON.stringify(refreshed) !== JSON.stringify(context.credentials)) {
      connection.credentialsEncrypted = refreshed;
      context.credentials = refreshed;
    }

    const accounts = await provider.getAccounts(context);
    const balances = await provider.getBalances(context, accounts);
    const cards = provider.supportsCards ? await provider.getCards(context) : [];

    const accountRows = await syncAccounts(em, connection, accounts, secretKey);
    await syncBalances(em, accountRows, balances);
    await syncCards(em, connection, accountRows, cards);

    let txCount = 0;
    let newTx = 0;
    for (const accountData of accounts) {
      const account = accountRows[accountData.providerAccountId];
      const transactions = await provider.getTransactions(context, accountData);
      const inserted = await syncTransactions({
        em,
        connectionId: String(connection.id),
        account,
        transactions: transactions.map((t) => ({
          providerTransactionId: t.providerTransactionId,
          amount: t.amount,
          currency: t.currency,
          transactionType: t.transactionType,
          transactionCategory: t.transactionCategory ?? null,
          description: t.description ?? null,
          merchantName: t.merchantName ?? null,
          merchantCategory: t.merchantCategory ?? null,
          transactionDate: t.transactionDate,
          settledDate: t.settledDate ?? null,
          runningBalance: t.runningBalance ?? null,
          rawPayload: t.rawPayload,
        })),
        secretKey,
      });
      txCount += transactions.length;
      newTx += inserted;

      if (provider.supportsPending) {
        const pending = await provider.getPendingTransactions(context, accountData);
        await syncPendingTransactions(
          em,
          account,
          pending.map((p) => ({
            providerTransactionId: p.providerTransactionId,
            amount: p.amount,
            currency: p.currency,
            description: p.description ?? null,
            merchantName: p.merchantName ?? null,
            transactionDate: p.transactionDate ?? null,
            rawPayload: p.rawPayload,
          })),
        );
      }
      if (provider.supportsDirectDebits) {
        const directDebits = await provider.getDirectDebits(context, accountData);
        await syncDirectDebits(em, account, directDebits);
      }
      if (provider.supportsStandingOrders) {
        const standingOrders = await provider.getStandingOrders(context, accountData);
        await syncStandingOrders(em, account, standingOrders);
      }
    }

    connection.lastSyncAt = new Date();
    connection.status = "active";
    connection.authStatus = "connected";
    if (context.credentials.expires_at) {
      connection.consentExpiresAt = new Date(
        String(context.credentials.expires_at).replace("Z", "+00:00"),
      );
    }

    markSyncRunSuccess(run, {
      accountsSynced: Object.keys(accountRows).length,
      transactionsSynced: txCount,
      newTransactions: newTx,
    });
    await em.flush();
    return run;
  } catch (exc) {
    if (exc instanceof ProviderAuthError) {
      connection.authStatus = "refresh_failed";
      connection.status = "error";
      await failRun(em, run, exc);
      return run;
    }
    if (exc instanceof ProviderRateLimitError) {
      await failRun(em, run, exc);
      return run;
    }
    if (exc instanceof SyncError) {
      if (connection.consentExpiresAt && connection.consentExpiresAt.getTime() <= Date.now()) {
        connection.authStatus = "consent_expired";
        connection.status = "expired";
      } else {
        connection.status = "error";
      }
      await failRun(em, run, exc);
      return run;
    }
    // Any other exception type is NOT ported into a failed SyncRun -- it propagates, matching
    // Python's own `sync_connection` (which only catches the 3 known provider/sync error types),
    // so the caller's own retry mechanism (BullMQ's cron-job attempts, per C-7) applies.
    throw exc;
  }
}

/**
 * Port of `SyncEngine.sync_connection_by_id` / `_load_connection_for_owner_context`: resolves the
 * connection's owner from a raw, unencrypted `user_id` column read (no DEK needed for that part),
 * then opens exactly that owner's DEK context (F0's `withUserDek`) before loading the full
 * connection and running `performSync`. This is the ONE function both the `sync_connection`
 * BullMQ job processor (`jobs/processors.ts`) and the broker-down inline-fallback path
 * (`jobs/client.ts`'s caller, plan C-3) call -- so "sync one connection by id" has exactly one
 * implementation regardless of how it was triggered.
 */
export async function syncConnectionById(
  em: EntityManager,
  connectionId: string,
  secretKey: string,
  existingRunId?: string | null,
): Promise<SyncRun> {
  const rows = (await em
    .getConnection()
    .execute("select user_id from provider_connections where id = ?", [connectionId])) as Array<{
    user_id: string;
  }>;
  const ownerUserId = rows[0]?.user_id;
  if (ownerUserId === undefined) {
    throw new Error("connection missing");
  }

  return withUserDek(em, String(ownerUserId), secretKey, async (ownerEm) => {
    const connection = await ownerEm.findOne(ProviderConnection, { id: connectionId });
    if (connection === null) {
      throw new Error("connection missing");
    }
    return performSync({ em: ownerEm, connection, existingRunId, secretKey });
  });
}

async function failRun(
  em: EntityManager,
  run: SyncRun,
  exc: ProviderAuthError | ProviderRateLimitError | SyncError,
): Promise<void> {
  markSyncRunFailed(run, { errorCode: exc.errorCode, errorDetail: exc.detail });
  await em.flush();
}

async function syncAccounts(
  em: EntityManager,
  connection: ProviderConnection,
  accounts: AccountData[],
  secretKey: string,
): Promise<Record<string, Account>> {
  const rows: Record<string, Account> = {};
  for (const item of accounts) {
    const row = await upsertEntity(
      em,
      Account,
      {
        user: connection.user.id,
        providerConnection: connection.id,
        providerAccountId: item.providerAccountId,
        accountType: item.accountType,
        currency: item.currency,
        displayName: item.displayName ?? null,
        iban: item.iban ?? null,
        sortCode: item.sortCode ?? null,
        accountNumber: item.accountNumber ?? null,
        isActive: true,
        rawPayload: item.rawPayload,
      } as never,
      { conflictFields: ["providerConnection", "providerAccountId"] },
    );
    rows[item.providerAccountId] = row;

    const identifierRows = extractIdentifiers(
      {
        providerAccountId: item.providerAccountId,
        accountType: item.accountType,
        currency: item.currency,
        displayName: item.displayName ?? null,
        iban: item.iban ?? null,
        sortCode: item.sortCode ?? null,
        accountNumber: item.accountNumber ?? null,
      },
      String(connection.user.id),
      connection.providerType,
      secretKey,
    );
    await resolveAccountIdentity(em, row, identifierRows, String(connection.user.id));
  }
  return rows;
}

async function syncBalances(
  em: EntityManager,
  accountRows: Record<string, Account>,
  balances: Array<{
    accountId: string;
    available: string | null;
    current: string | null;
    currency: string;
    overdraft?: string | null;
    creditLimit?: string | null;
    asOf?: Date | null;
    rawPayload: unknown;
  }>,
): Promise<void> {
  for (const item of balances) {
    const account = accountRows[item.accountId];
    if (account === undefined) {
      continue;
    }
    const row = em.create(Balance, {
      account,
      available: item.available,
      current: item.current,
      currency: item.currency,
      overdraft: item.overdraft ?? null,
      creditLimit: item.creditLimit ?? null,
      asOf: item.asOf ?? null,
      recordedAt: new Date(),
      rawPayload: item.rawPayload,
    } as never);
    em.persist(row);
  }
  await em.flush();
}

async function syncCards(
  em: EntityManager,
  connection: ProviderConnection,
  accountRows: Record<string, Account>,
  cards: Array<{
    providerCardId: string;
    accountProviderId?: string | null;
    displayName?: string | null;
    cardNetwork?: string | null;
    partialCardNumber?: string | null;
    currency?: string | null;
    creditLimit?: string | null;
    rawPayload: unknown;
  }>,
): Promise<void> {
  for (const item of cards) {
    const account = item.accountProviderId ? accountRows[item.accountProviderId] : undefined;
    await upsertEntity(
      em,
      Card,
      {
        providerConnection: connection.id,
        providerCardId: item.providerCardId,
        account: account ? account.id : null,
        displayName: item.displayName ?? null,
        cardNetwork: item.cardNetwork ?? null,
        partialCardNumber: item.partialCardNumber ?? null,
        currency: item.currency ?? null,
        creditLimit: item.creditLimit ?? null,
        rawPayload: item.rawPayload,
      } as never,
      { conflictFields: ["providerConnection", "providerCardId"] },
    );
  }
}

async function syncDirectDebits(
  em: EntityManager,
  account: Account,
  items: Array<{
    providerMandateId: string | null;
    name: string;
    status?: string | null;
    amount?: string | null;
    currency?: string | null;
    frequency?: string | null;
    reference?: string | null;
    lastPaymentDate?: string | null;
    nextPaymentDate?: string | null;
    nextPaymentAmount?: string | null;
    rawPayload: unknown;
  }>,
): Promise<void> {
  for (const item of items) {
    await upsertEntity(
      em,
      DirectDebit,
      {
        account: account.id,
        providerMandateId: item.providerMandateId,
        name: item.name,
        status: item.status ?? null,
        amount: item.amount ?? null,
        currency: item.currency ?? null,
        frequency: item.frequency ?? null,
        reference: item.reference ?? null,
        lastPaymentDate: item.lastPaymentDate ?? null,
        nextPaymentDate: item.nextPaymentDate ?? null,
        nextPaymentAmount: item.nextPaymentAmount ?? null,
        rawPayload: item.rawPayload,
      } as never,
      { conflictFields: ["account", "providerMandateId"] },
    );
  }
}

async function syncStandingOrders(
  em: EntityManager,
  account: Account,
  items: Array<{
    providerStandingOrderId: string | null;
    reference?: string | null;
    status?: string | null;
    currency?: string | null;
    frequency?: string | null;
    firstPaymentDate?: string | null;
    firstPaymentAmount?: string | null;
    nextPaymentDate?: string | null;
    nextPaymentAmount?: string | null;
    finalPaymentDate?: string | null;
    finalPaymentAmount?: string | null;
    previousPaymentDate?: string | null;
    previousPaymentAmount?: string | null;
    rawPayload: unknown;
  }>,
): Promise<void> {
  for (const item of items) {
    await upsertEntity(
      em,
      StandingOrder,
      {
        account: account.id,
        providerStandingOrderId: item.providerStandingOrderId,
        reference: item.reference ?? null,
        status: item.status ?? null,
        currency: item.currency ?? null,
        frequency: item.frequency ?? null,
        firstPaymentDate: item.firstPaymentDate ?? null,
        firstPaymentAmount: item.firstPaymentAmount ?? null,
        nextPaymentDate: item.nextPaymentDate ?? null,
        nextPaymentAmount: item.nextPaymentAmount ?? null,
        finalPaymentDate: item.finalPaymentDate ?? null,
        finalPaymentAmount: item.finalPaymentAmount ?? null,
        previousPaymentDate: item.previousPaymentDate ?? null,
        previousPaymentAmount: item.previousPaymentAmount ?? null,
        rawPayload: item.rawPayload,
      } as never,
      { conflictFields: ["account", "providerStandingOrderId"] },
    );
  }
}
