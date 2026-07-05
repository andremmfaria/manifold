/**
 * Phase F1 "direct-debits" resource-group handler module. R-A EXTENSION (this revision, plan §8
 * Phase D, `manifold-design-migration.md` line ~301): `GET /api/v1/direct-debits`, a brand-new
 * list-ALL-accessible-scope operation with no Python equivalent -- `direct_debits.py` only exposes
 * the per-account nested listing, which stays put in `handlers/accounts.ts::getAccountDirectDebits`
 * (unchanged, still delegates to the per-account scope check there). This module owns ONLY the new
 * list-all op.
 *
 * Fan-out mirrors `handlers/cards.ts::listCards`'s two-step raw-then-per-owner-decrypt pattern:
 * `DirectDebit` has no direct owner relation of its own (only `DirectDebit.account`), so this reads
 * the caller's whole accessible scope's `Account` ids first (unencrypted `id`/`user` columns, no
 * DEK needed), then every `DirectDebit` belonging to one of those accounts (again unencrypted `id`/
 * `account` columns only), groups by owner, and decrypts each owner's batch via
 * `auth/scope.ts::queryPerOwner` -- never a single cross-owner query decrypted under one DEK
 * context, per the plan's explicit R-a instruction and F0's F6 acceptance criterion.
 */
import type { RequestHandler } from "express";
import type { EntityManager } from "@mikro-orm/core";
import type { Decimal } from "decimal.js";

import { Account } from "../entities/accounts.js";
import { DirectDebit } from "../entities/recurring.js";
import { getAccessibleScope, queryPerOwner, resolveOwnerUserId } from "../auth/scope.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

function dec(v: unknown): string | undefined {
  return v === null || v === undefined ? undefined : String(v as Decimal);
}

function serializeDirectDebit(item: DirectDebit) {
  return {
    id: item.id,
    account_id: item.account.id,
    provider_mandate_id: item.providerMandateId ?? undefined,
    name: item.name,
    status: item.status ?? undefined,
    amount: dec(item.amount),
    currency: item.currency ?? undefined,
    frequency: item.frequency ?? undefined,
    reference: item.reference ?? undefined,
    last_payment_date: item.lastPaymentDate ?? undefined,
    next_payment_date: item.nextPaymentDate ?? undefined,
    next_payment_amount: dec(item.nextPaymentAmount),
    created_at: item.createdAt.toISOString(),
    updated_at: item.updatedAt.toISOString(),
  };
}

/** Every `Account` id in `ownerIds`' scope, mapped back to its owner -- unencrypted columns only
 *  (`id`/`user`), safe with no DEK context active. Shared shape for both `direct-debits.ts` and
 *  `standing-orders.ts`'s identical fan-out pattern (each keeps its own copy -- see this module's
 *  doc comment on why no shared util file is introduced here). */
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

export function createDirectDebitsHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { secretKey } = deps;

  const listDirectDebits: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const scope = await getAccessibleScope(em, user.id, "direct_debits", "R");

      const ownerByAccount = await accountOwnerMap(em, scope);
      const ddRows = await em.find(
        DirectDebit,
        { account: { $in: [...ownerByAccount.keys()] } } as never,
        { fields: ["id", "account"] },
      );

      const idsByOwner = new Map<string, string[]>();
      for (const row of ddRows) {
        const ownerId = ownerByAccount.get(row.account.id)!;
        const bucket = idsByOwner.get(ownerId);
        if (bucket) {
          bucket.push(row.id);
        } else {
          idsByOwner.set(ownerId, [row.id]);
        }
      }

      const serializedById = new Map<string, ReturnType<typeof serializeDirectDebit>>();
      await queryPerOwner(em, idsByOwner.keys(), secretKey, async (ownerEm, ownerId) => {
        const ids = idsByOwner.get(ownerId)!;
        const rows = await ownerEm.find(DirectDebit, { id: { $in: ids } } as never, {
          orderBy: { createdAt: "desc" },
        });
        for (const row of rows) {
          serializedById.set(row.id, serializeDirectDebit(row));
        }
        return [];
      });

      // Re-sort globally by created_at desc (per-owner batches above are individually sorted, but
      // `queryPerOwner`'s owner-iteration order would otherwise clump each owner's rows together).
      const items = [...serializedById.values()].sort((a, b) =>
        b.created_at.localeCompare(a.created_at),
      );
      res.status(200).json(items);
    })().catch(next);
  };

  return {
    routes: [route("get", "/api/v1/direct-debits", listDirectDebits)],
  };
}
