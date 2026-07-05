/**
 * Phase F1 "recurrence-profiles" resource-group handler module -- port of
 * `api/recurrence_profiles.py` (2 operations, read-only). `domain/recurrence.ts` (Phase E) is the
 * background-job detection engine that WRITES these rows; this module only reads/serializes them,
 * scoped via the owning `Account.user` (`RecurrenceProfile` has no direct `user` FK of its own, so
 * ownership is derived by joining to `accounts`).
 *
 * Like `handlers/notification-deliveries.ts`, the join-based owner projection uses raw SQL via
 * `em.getConnection().execute(...)` for the unencrypted id/owner columns only (no single MikroORM
 * relation path expresses "this profile's account's owner" as a typed filter) -- same pattern
 * `jobs/alarm-evaluation.ts` already established. The actual (encrypted) row is then loaded and
 * serialized under that owner's DEK via `withUserDek`.
 */
import type { RequestHandler } from "express";
import type { EntityManager } from "@mikro-orm/core";
import type { Decimal } from "decimal.js";

import { ForbiddenError, OutOfScopeError } from "../auth/errors.js";
import { getAccessibleScope } from "../auth/scope.js";
import { withUserDek } from "../auth/dek.js";
import { RecurrenceProfile } from "../entities/recurring.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

function forbidSuperadmin(user: { role: string }): void {
  if (user.role === "superadmin") {
    throw new ForbiddenError("forbidden");
  }
}

function iso(v: Date | null | undefined): string | undefined {
  return v === null || v === undefined ? undefined : v.toISOString();
}

/** Decimal-typed encrypted columns decrypt to a `decimal.js` `Decimal` instance (or `null`) --
 *  `String(v)` calls `Decimal#toString()`, preserving the exact digit string stored. */
function dec(v: unknown): string | undefined {
  return v === null || v === undefined ? undefined : String(v as Decimal);
}

function getPageParams(req: { query: Record<string, unknown> }): {
  page: number;
  pageSize: number;
} {
  const page = Math.max(1, Number(req.query.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size ?? 50)));
  return { page, pageSize };
}

function serializeProfile(item: RecurrenceProfile) {
  return {
    id: item.id,
    account_id: item.account.id,
    label: item.label ?? undefined,
    merchant_pattern: item.merchantPattern ?? undefined,
    amount_mean: dec(item.amountMean),
    amount_stddev: dec(item.amountStddev),
    cadence_days: item.cadenceDays ?? undefined,
    cadence_stddev:
      item.cadenceStddev !== null && item.cadenceStddev !== undefined
        ? Number(item.cadenceStddev)
        : undefined,
    confidence:
      item.confidence !== null && item.confidence !== undefined
        ? Number(item.confidence)
        : undefined,
    first_seen: iso(item.firstSeen),
    last_seen: iso(item.lastSeen),
    next_predicted_at: iso(item.nextPredictedAt),
    next_predicted_amount: dec(item.nextPredictedAmount),
    status: item.status ?? undefined,
    data_source: item.dataSource ?? undefined,
    created_at: item.createdAt.toISOString(),
    updated_at: item.updatedAt.toISOString(),
  };
}

interface OwnerRow {
  id: string;
  owner_user_id: string;
}

/** Port of `recurrence_profiles.py`'s `join(accounts, ...)` owner derivation -- raw SQL for the
 *  unencrypted id/owner projection (see this module's top doc comment). */
function buildOwnerSql(
  scopeIds: string[],
  filters: { profileId?: string },
): { sql: string; params: unknown[] } {
  const placeholders = scopeIds.map(() => "?").join(",");
  let sql = `
    select rp.id as id, a.user_id as owner_user_id
    from recurrence_profiles rp
    join accounts a on rp.account_id = a.id
    where a.user_id in (${placeholders})
  `;
  const params: unknown[] = [...scopeIds];
  if (filters.profileId !== undefined) {
    sql += " and rp.id = ?";
    params.push(filters.profileId);
  }
  return { sql, params };
}

export function createRecurrenceProfilesHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { secretKey } = deps;

  const listRecurrenceProfiles: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      forbidSuperadmin(user);
      const em: EntityManager = req.authEm!;
      const { page, pageSize } = getPageParams(req);

      const scope = await getAccessibleScope(em, user.id);
      const scopeIds = [...scope];
      const { sql, params } = buildOwnerSql(scopeIds, {});

      const countRows = (await em
        .getConnection()
        .execute(`select count(*) as count from (${sql}) t`, params)) as Array<{ count: number }>;
      const total = Number(countRows[0]?.count ?? 0);

      const rows = (await em
        .getConnection()
        .execute(`${sql} order by rp.created_at desc limit ? offset ?`, [
          ...params,
          pageSize,
          (page - 1) * pageSize,
        ])) as OwnerRow[];

      const items = [];
      for (const row of rows) {
        const item = await withUserDek(em, row.owner_user_id, secretKey, async (ownerEm) => {
          const profile = await ownerEm.findOne(RecurrenceProfile, { id: row.id });
          if (profile === null) {
            throw new OutOfScopeError();
          }
          return serializeProfile(profile);
        });
        items.push(item);
      }
      res.status(200).json({ items, total, page, page_size: pageSize });
    })().catch(next);
  };

  const getRecurrenceProfile: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      forbidSuperadmin(user);
      const em: EntityManager = req.authEm!;
      const profileId = String(req.params.profile_id);

      const scope = await getAccessibleScope(em, user.id);
      const scopeIds = [...scope];
      const { sql, params } = buildOwnerSql(scopeIds, { profileId });
      const rows = (await em.getConnection().execute(sql, params)) as OwnerRow[];
      const row = rows[0];
      if (row === undefined) {
        throw new OutOfScopeError();
      }

      const view = await withUserDek(em, row.owner_user_id, secretKey, async (ownerEm) => {
        const profile = await ownerEm.findOne(RecurrenceProfile, { id: profileId });
        if (profile === null) {
          throw new OutOfScopeError();
        }
        return serializeProfile(profile);
      });
      res.status(200).json(view);
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/recurrence-profiles", listRecurrenceProfiles),
      route("get", "/api/v1/recurrence-profiles/:profile_id", getRecurrenceProfile),
    ],
  };
}
