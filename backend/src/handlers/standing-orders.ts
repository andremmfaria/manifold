/**
 * Phase F1 "standing-orders" resource-group handler module. R-A EXTENSION (this revision, plan §8
 * Phase D, `manifold-design-migration.md` line ~301): `GET /api/v1/standing-orders`, a brand-new
 * list-ALL-accessible-scope operation with no Python equivalent -- `standing_orders.py` only
 * exposes the per-account nested listing, which stays put in
 * `handlers/accounts.ts::getAccountStandingOrders` (unchanged, still delegates to the per-account
 * scope check there). This module owns ONLY the new list-all op.
 *
 * Fan-out mirrors `handlers/direct-debits.ts::listDirectDebits`'s identical two-step
 * raw-then-per-owner-decrypt pattern (see that module's doc comment for the full rationale):
 * `StandingOrder` has no direct owner relation of its own (only `StandingOrder.account`), so this
 * resolves the caller's whole accessible scope's `Account` ids first (unencrypted columns, no DEK
 * needed), then every `StandingOrder` belonging to one of those accounts, groups by owner, and
 * decrypts each owner's batch via `auth/scope.ts::queryPerOwner`.
 */
import type { RequestHandler } from "express";
import type { EntityManager } from "@mikro-orm/core";
import type { Decimal } from "decimal.js";

import { Account } from "../entities/accounts.js";
import { StandingOrder } from "../entities/recurring.js";
import { getAccessibleScope, queryPerOwner, resolveOwnerUserId } from "../auth/scope.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

function dec(v: unknown): string | undefined {
  return v === null || v === undefined ? undefined : String(v as Decimal);
}

function serializeStandingOrder(item: StandingOrder) {
  return {
    id: item.id,
    account_id: item.account.id,
    provider_standing_order_id: item.providerStandingOrderId ?? undefined,
    reference: item.reference ?? undefined,
    status: item.status ?? undefined,
    currency: item.currency ?? undefined,
    frequency: item.frequency ?? undefined,
    first_payment_date: item.firstPaymentDate ?? undefined,
    first_payment_amount: dec(item.firstPaymentAmount),
    next_payment_date: item.nextPaymentDate ?? undefined,
    next_payment_amount: dec(item.nextPaymentAmount),
    final_payment_date: item.finalPaymentDate ?? undefined,
    final_payment_amount: dec(item.finalPaymentAmount),
    previous_payment_date: item.previousPaymentDate ?? undefined,
    previous_payment_amount: dec(item.previousPaymentAmount),
    created_at: item.createdAt.toISOString(),
    updated_at: item.updatedAt.toISOString(),
  };
}

/** Every `Account` id in `ownerIds`' scope, mapped back to its owner -- unencrypted columns only
 *  (`id`/`user`), safe with no DEK context active. Kept as its own copy rather than importing
 *  `direct-debits.ts`'s identical helper -- each handler module in this phase is a self-contained
 *  file per the plan's per-resource-group module convention (`route-types.ts`'s doc comment), and
 *  cross-handler-module imports aren't part of that convention. */
async function accountOwnerMap(
  em: EntityManager,
  ownerIds: Iterable<string>,
): Promise<Map<string, string>> {
  const rows = await em.find(Account, { user: { $in: [...ownerIds] } } as never, {
    fields: ["id", "user"],
  });
  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(row.id, resolveOwnerUserId(row)!);
  }
  return map;
}

export function createStandingOrdersHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { secretKey } = deps;

  const listStandingOrders: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const scope = await getAccessibleScope(em, user.id, "standing_orders", "R");

      const ownerByAccount = await accountOwnerMap(em, scope);
      const soRows = await em.find(
        StandingOrder,
        { account: { $in: [...ownerByAccount.keys()] } } as never,
        { fields: ["id", "account"] },
      );

      const idsByOwner = new Map<string, string[]>();
      for (const row of soRows) {
        const ownerId = ownerByAccount.get(row.account.id)!;
        const bucket = idsByOwner.get(ownerId);
        if (bucket) {
          bucket.push(row.id);
        } else {
          idsByOwner.set(ownerId, [row.id]);
        }
      }

      const serializedById = new Map<string, ReturnType<typeof serializeStandingOrder>>();
      await queryPerOwner(em, idsByOwner.keys(), secretKey, async (ownerEm, ownerId) => {
        const ids = idsByOwner.get(ownerId)!;
        const rows = await ownerEm.find(StandingOrder, { id: { $in: ids } } as never, {
          orderBy: { createdAt: "desc" },
        });
        for (const row of rows) {
          serializedById.set(row.id, serializeStandingOrder(row));
        }
        return [];
      });

      // Re-sort globally by created_at desc -- see `direct-debits.ts::listDirectDebits`'s identical
      // comment for why (`queryPerOwner`'s owner-iteration order clumps each owner's rows together).
      const items = [...serializedById.values()].sort((a, b) =>
        b.created_at.localeCompare(a.created_at),
      );
      res.status(200).json(items);
    })().catch(next);
  };

  return {
    routes: [route("get", "/api/v1/standing-orders", listStandingOrders)],
  };
}
