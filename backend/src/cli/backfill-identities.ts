import type { MikroORM } from "@mikro-orm/core";

import { withUserDek } from "../auth/dek.js";
import { backfillUser, findUsersWithUnassignedAccounts } from "../domain/identity-backfill.js";
import type { BackfillUserTotals } from "../domain/identity-backfill.js";

/**
 * Node port of `manifold.cli::backfill_identities_cmd` / `domain.identity_backfill.
 * backfill_identities`'s top-level loop. Per `domain/identity-backfill.ts`'s own doc comment,
 * that module deliberately does NOT open its own per-user DEK context -- this CLI command is the
 * one Phase F2.5 place that does, via F0's `withUserDek` (not a bespoke implementation). Idempotent
 * -- a second run with no new unassigned accounts is a no-op, matching Python's own contract.
 */
export interface BackfillIdentitiesResult {
  usersProcessed: number;
  accountsProcessed: number;
  accountsSkipped: number;
}

export async function runBackfillIdentities(
  orm: MikroORM,
  secretKey: string,
): Promise<BackfillIdentitiesResult> {
  const em = orm.em.fork();
  const userIds = await findUsersWithUnassignedAccounts(em);

  const totals: BackfillUserTotals = { accountsProcessed: 0, accountsSkipped: 0 };
  for (const userId of userIds) {
    await withUserDek(em, userId, secretKey, (ownerEm) =>
      backfillUser(ownerEm, userId, secretKey, totals),
    );
  }

  return {
    usersProcessed: userIds.length,
    accountsProcessed: totals.accountsProcessed,
    accountsSkipped: totals.accountsSkipped,
  };
}
