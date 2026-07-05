/**
 * Phase F1 "cards" resource-group handler module -- port of `api/cards.py` (4 operations).
 *
 * A `Card` has no direct `user`/owner relation of its own -- ownership is derived by joining
 * through `ProviderConnection.user` (`Card.providerConnection -> ProviderConnection.user`), the
 * same indirection Python's raw-column joins (`Card.__table__.join(ProviderConnection.__table__,
 * ...)`) use. This module resolves that join with two partial-field (`fields: [...]`) reads
 * instead of one SQL join -- MikroORM's typed query builder doesn't make a portable 2-hop-relation
 * partial-select trivial across sqlite/pg/mariadb the way a raw join does, and this is cheap here
 * (small tables, no pagination) -- rather than one populate-and-hope-for-partial-hydration call,
 * for the same "never touch an encrypted column outside the resource owner's own DEK context"
 * reason `accounts.ts::loadAccountScopeRow` documents.
 */
import type { RequestHandler } from "express";
import type { EntityManager } from "@mikro-orm/core";
import type { Decimal } from "decimal.js";

import { Card } from "../entities/cards.js";
import { ProviderConnection } from "../entities/accounts.js";
import { Balance } from "../entities/cards.js";
import { Transaction } from "../entities/transactions.js";
import {
  assertInScope,
  getAccessibleScope,
  queryPerOwner,
  resolveOwnerUserId,
} from "../auth/scope.js";
import { withUserDek } from "../auth/dek.js";
import { OutOfScopeError } from "../auth/errors.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

function dec(v: unknown): string | undefined {
  return v === null || v === undefined ? undefined : String(v as Decimal);
}

function iso(v: Date | null | undefined): string | undefined {
  return v === null || v === undefined ? undefined : v.toISOString();
}

function serializeCard(item: Card) {
  return {
    id: item.id,
    provider_connection_id: item.providerConnection.id,
    account_id: item.account?.id ?? undefined,
    provider_card_id: item.providerCardId,
    display_name: item.displayName ?? undefined,
    card_network: item.cardNetwork ?? undefined,
    partial_card_number: item.partialCardNumber ?? undefined,
    currency: item.currency ?? undefined,
    credit_limit: dec(item.creditLimit),
    created_at: item.createdAt.toISOString(),
    updated_at: item.updatedAt.toISOString(),
  };
}

function serializeBalance(item: Balance) {
  return {
    id: item.id,
    account_id: item.account?.id ?? undefined,
    card_id: item.card?.id ?? undefined,
    available: dec(item.available),
    current: dec(item.current),
    currency: item.currency ?? undefined,
    overdraft: dec(item.overdraft),
    credit_limit: dec(item.creditLimit),
    as_of: iso(item.asOf),
    recorded_at: item.recordedAt.toISOString(),
    created_at: item.createdAt.toISOString(),
  };
}

function serializeTransaction(item: Transaction) {
  return {
    id: item.id,
    account_id: item.account?.id ?? undefined,
    card_id: item.card?.id ?? undefined,
    provider_transaction_id: item.providerTransactionId,
    status: item.status,
    amount: dec(item.amount),
    currency: item.currency ?? undefined,
    transaction_type: item.transactionType ?? undefined,
    transaction_category: item.transactionCategory ?? undefined,
    description: item.description ?? undefined,
    merchant_name: item.merchantName ?? undefined,
    merchant_category: item.merchantCategory ?? undefined,
    transaction_date: item.transactionDate ?? undefined,
    settled_date: item.settledDate ?? undefined,
    running_balance: dec(item.runningBalance),
    is_recurring_candidate: item.isRecurringCandidate,
    recurrence_profile_id: item.recurrenceProfile?.id ?? undefined,
    created_at: item.createdAt.toISOString(),
    updated_at: item.updatedAt.toISOString(),
  };
}

interface CardScopeRow {
  id: string;
  ownerId: string;
}

/** Resolves a card's owner by joining through its `ProviderConnection` -- two partial (`fields`)
 *  reads, neither of which touches an encrypted column, so this is safe to call with no DEK
 *  context active (see module doc comment). Returns `null` if the card doesn't exist. */
async function loadCardScopeRow(em: EntityManager, cardId: string): Promise<CardScopeRow | null> {
  const card = await em.findOne(Card, { id: cardId } as never, {
    fields: ["id", "providerConnection"],
  });
  if (card === null) {
    return null;
  }
  const connection = await em.findOne(
    ProviderConnection,
    { id: card.providerConnection.id } as never,
    { fields: ["id", "user"] },
  );
  if (connection === null) {
    return null;
  }
  const ownerId = resolveOwnerUserId(connection);
  if (ownerId === null) {
    return null;
  }
  return { id: card.id, ownerId };
}

/** Every current caller is a GET (cards has no per-card PATCH/DELETE) -- hardcodes `"R"`. */
async function requireCardInScope(
  em: EntityManager,
  currentUserId: string,
  cardId: string,
): Promise<CardScopeRow> {
  const row = await loadCardScopeRow(em, cardId);
  if (row === null) {
    throw new OutOfScopeError();
  }
  const scope = await getAccessibleScope(em, currentUserId, "cards", "R");
  assertInScope(scope, row.ownerId);
  return row;
}

export function createCardsHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { secretKey } = deps;

  const listCards: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const scope = await getAccessibleScope(em, user.id, "cards", "R");
      const scopeIds = [...scope];

      // Two-step raw (unencrypted) join, mirroring `cards.py::list_cards`'s SQL join: first find
      // every in-scope owner's ProviderConnection ids, then every Card that belongs to one of them.
      const connectionRows = await em.find(
        ProviderConnection,
        { user: { $in: scopeIds } } as never,
        { fields: ["id", "user"] },
      );
      const ownerByConnection = new Map<string, string>();
      for (const conn of connectionRows) {
        ownerByConnection.set(conn.id, resolveOwnerUserId(conn)!);
      }

      const cardRows = await em.find(
        Card,
        { providerConnection: { $in: [...ownerByConnection.keys()] } } as never,
        { fields: ["id", "providerConnection"] },
      );

      const idsByOwner = new Map<string, string[]>();
      for (const row of cardRows) {
        const ownerId = ownerByConnection.get(row.providerConnection.id)!;
        const bucket = idsByOwner.get(ownerId);
        if (bucket) {
          bucket.push(row.id);
        } else {
          idsByOwner.set(ownerId, [row.id]);
        }
      }

      const serializedById = new Map<string, ReturnType<typeof serializeCard>>();
      await queryPerOwner(em, idsByOwner.keys(), secretKey, async (ownerEm, ownerId) => {
        const ids = idsByOwner.get(ownerId)!;
        const cards = await ownerEm.find(Card, { id: { $in: ids } } as never);
        for (const card of cards) {
          serializedById.set(card.id, serializeCard(card));
        }
        return [];
      });

      const items = cardRows
        .map((row) => serializedById.get(row.id))
        .filter((v): v is ReturnType<typeof serializeCard> => v !== undefined);
      res.status(200).json(items);
    })().catch(next);
  };

  const getCard: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const cardId = String(req.params.card_id);
      const { ownerId } = await requireCardInScope(em, user.id, cardId);

      const dto = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const card = await ownerEm.findOne(Card, { id: cardId } as never);
        if (card === null) {
          throw new OutOfScopeError();
        }
        return serializeCard(card);
      });
      res.status(200).json(dto);
    })().catch(next);
  };

  const getCardBalances: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const cardId = String(req.params.card_id);
      const { ownerId } = await requireCardInScope(em, user.id, cardId);

      const items = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const rows = await ownerEm.find(Balance, { card: cardId } as never, {
          orderBy: { recordedAt: "desc" },
        });
        return rows.map(serializeBalance);
      });
      res.status(200).json(items);
    })().catch(next);
  };

  const getCardTransactions: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const cardId = String(req.params.card_id);
      const { ownerId } = await requireCardInScope(em, user.id, cardId);

      const items = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const rows = await ownerEm.find(Transaction, { card: cardId } as never);
        return rows.map(serializeTransaction);
      });
      res.status(200).json(items);
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/cards", listCards),
      route("get", "/api/v1/cards/:card_id", getCard),
      route("get", "/api/v1/cards/:card_id/balances", getCardBalances),
      route("get", "/api/v1/cards/:card_id/transactions", getCardTransactions),
    ],
  };
}
