import type { EntityManager } from "@mikro-orm/core";

import { Account } from "../entities/accounts.js";
import { extractIdentifiers, resolveAccountIdentity } from "./account-identity.js";
import type { AccountIdentityInput } from "./account-identity.js";

/**
 * Node port of `manifold.domain.identity_backfill` (`backend/src/manifold/domain/
 * identity_backfill.py`), plan §8 Phase E task 6. One-shot idempotent backfill of existing
 * accounts into identities, re-using `resolveAccountIdentity`'s live sync-engine match/create/
 * merge logic -- zero duplicated matching rules.
 *
 * Architectural deviation from Python (explicit, per the migration plan, not a doc/code
 * inconsistency): Python's `_run_backfill` opens its own per-user `EncryptionService.
 * user_dek_context` in a loop. This port does NOT -- the plan places per-user DEK-context
 * management in Phase F0's `withUserDek` CLI helper, invoked by the (not-yet-built)
 * `backfill-identities` CLI (Phase F2.5). This module exposes the two building blocks that CLI
 * needs (`findUsersWithUnassignedAccounts`, `backfillUser`) and assumes a DEK context is already
 * active whenever `backfillUser` runs, exactly like every other call site in this port's
 * `account-identity.ts` (which also never opens its own DEK context).
 */

export interface BackfillUserTotals {
  accountsProcessed: number;
  /** Always 0 -- mirrors Python's own `_backfill_user`, which declares this key but never
   *  increments it (dead field in the source, ported as-is, not a bug this port silently fixes). */
  accountsSkipped: number;
}

/**
 * Build a minimal `AccountIdentityInput` DTO from a decrypted `Account` ORM row. The encrypted
 * fields (iban/sortCode/accountNumber/currency) must be read inside the caller's active DEK
 * context so they decrypt transparently -- matches Python's `_account_to_dto` exactly, including
 * the `currency || "GBP"` defensive fallback (dead in practice: the column is NOT NULL in both
 * schemas, kept only for parity with the Python source's own belt-and-braces default).
 */
function accountToDto(account: Account): AccountIdentityInput {
  return {
    providerAccountId: String(account.providerAccountId),
    accountType: account.accountType,
    currency: account.currency || "GBP",
    displayName: account.displayName ?? null,
    iban: account.iban ?? null,
    sortCode: account.sortCode ?? null,
    accountNumber: account.accountNumber ?? null,
  };
}

/**
 * Distinct `user_id`s with at least one account missing an `identity_id`. Mirrors Python's
 * `select(Account.user_id).where(Account.identity_id.is_(None)).distinct()` -- implemented as a
 * full fetch + JS `Set` de-dupe rather than a SQL `DISTINCT` projection, since MikroORM's
 * QueryBuilder-free `find()` has no portable "select one column distinct" shorthand across
 * sqlite/pg/mariadb; functionally equivalent for this batch-job's data volumes.
 */
export async function findUsersWithUnassignedAccounts(em: EntityManager): Promise<string[]> {
  const rows = await em.find(Account, { identity: null } as never, { fields: ["user"] });
  return [...new Set(rows.map((r) => String(r.user.id)))];
}

/**
 * Process all unassigned accounts for one user, oldest-first (a processing-order courtesy --
 * correctness of the oldest-wins merge inside `resolveAccountIdentity` is independent of order,
 * per the Python source's own docstring and this port's order-independence test). MUST be called
 * with that user's DEK context already active (see module doc comment above) -- this function
 * does not open one itself.
 */
export async function backfillUser(
  em: EntityManager,
  userId: string,
  secretKey: string,
  totals: BackfillUserTotals,
): Promise<void> {
  const unassigned = await em.find(Account, { user: userId, identity: null } as never, {
    orderBy: { createdAt: "asc", id: "asc" },
  });

  for (const account of unassigned) {
    const dto = accountToDto(account);
    // provider_type is not stored on Account; the "json" sentinel is safe because
    // MULTI_CURRENCY_PROVIDERS is empty today -- the currency dimension is a no-op (matches
    // Python's `_backfill_user` comment exactly).
    const identifierRows = extractIdentifiers(dto, userId, "json", secretKey);

    await resolveAccountIdentity(em, account, identifierRows, userId);
    await em.flush();

    totals.accountsProcessed += 1;
  }
}
