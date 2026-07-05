/**
 * Phase F1 "notification-deliveries" resource-group handler module -- port of
 * `api/notification_deliveries.py` (2 operations, read-only). Distinct from `notifiers.py`'s
 * `GET /notifiers/{id}/deliveries` (that one's home is `handlers/notifiers.ts`) -- this module's
 * two ops list/get ACROSS all of the caller's scope, deriving ownership by joining through
 * `NotificationDelivery -> AlarmFiringEvent -> AlarmDefinition` (falling back to the delivery's own
 * direct `user_id` for system-level notifications with no owning alarm), exactly matching Python's
 * `_base_stmt`'s `outerjoin` + `coalesce(alarm_definitions.user_id, notification_deliveries.user_id)`.
 *
 * That coalesce-across-two-nullable-FKs shape isn't expressible as a plain MikroORM entity filter
 * (no single relation path reaches "this delivery's owner"), so the owner-resolution queries here
 * use raw SQL via `em.getConnection().execute(...)` for the UNENCRYPTED id/owner projection only --
 * the same pattern `jobs/alarm-evaluation.ts` already established for exactly this kind of
 * "read plain FK columns without opening any DEK context" query. Once an owner id is known, the
 * actual (encrypted) row is loaded and serialized under that owner's DEK via `withUserDek`, same as
 * every other handler in this phase.
 */
import type { RequestHandler } from "express";
import type { EntityManager } from "@mikro-orm/core";

import { ForbiddenError, OutOfScopeError } from "../auth/errors.js";
import { getAccessibleScope } from "../auth/scope.js";
import { withUserDek } from "../auth/dek.js";
import { NotificationDelivery } from "../entities/alarms.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

function forbidSuperadmin(user: { role: string }): void {
  if (user.role === "superadmin") {
    throw new ForbiddenError("forbidden");
  }
}

function iso(v: Date | null | undefined): string | undefined {
  return v === null || v === undefined ? undefined : v.toISOString();
}

function getPageParams(req: { query: Record<string, unknown> }): {
  page: number;
  pageSize: number;
} {
  const page = Math.max(1, Number(req.query.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size ?? 50)));
  return { page, pageSize };
}

/** Duplicated in `handlers/notifiers.ts` -- matches Python's own verbatim duplication of
 *  `_serialize_delivery` across `notifiers.py`/`notification_deliveries.py`. */
function serializeDelivery(item: NotificationDelivery) {
  return {
    id: item.id,
    alarm_firing_event_id: item.alarmFiringEvent?.id ?? undefined,
    notifier_id: item.notifier?.id ?? undefined,
    user_id: item.user?.id ?? undefined,
    notification_type: item.notificationType,
    status: item.status,
    attempt_count: item.attemptCount,
    rendered_subject: item.renderedSubject ?? undefined,
    rendered_body: item.renderedBody ?? undefined,
    error_message: item.errorMessage ?? undefined,
    created_at: item.createdAt.toISOString(),
    first_attempted_at: iso(item.firstAttemptedAt),
    last_attempted_at: iso(item.lastAttemptedAt),
    delivered_at: iso(item.deliveredAt),
  };
}

interface OwnerRow {
  id: string;
  owner_user_id: string | null;
}

/** Port of `notification_deliveries.py::_base_stmt` -- raw SQL because the coalesce-across-two-
 *  nullable-FKs owner derivation has no single MikroORM relation path to express as a typed filter. */
function buildOwnerSql(
  scopeIds: string[],
  filters: { alarmId?: string; notifierId?: string; deliveryId?: string },
): { sql: string; params: unknown[] } {
  const placeholders = scopeIds.map(() => "?").join(",");
  let sql = `
    select nd.id as id,
           coalesce(ad.user_id, nd.user_id) as owner_user_id
    from notification_deliveries nd
    left join alarm_firing_events afe on nd.alarm_firing_event_id = afe.id
    left join alarm_definitions ad on afe.alarm_id = ad.id
    where (ad.user_id in (${placeholders}) or nd.user_id in (${placeholders}))
  `;
  const params: unknown[] = [...scopeIds, ...scopeIds];
  if (filters.alarmId !== undefined) {
    sql += " and ad.id = ?";
    params.push(filters.alarmId);
  }
  if (filters.notifierId !== undefined) {
    sql += " and nd.notifier_id = ?";
    params.push(filters.notifierId);
  }
  if (filters.deliveryId !== undefined) {
    sql += " and nd.id = ?";
    params.push(filters.deliveryId);
  }
  return { sql, params };
}

export function createNotificationDeliveriesHandlers(deps: HandlerDeps): {
  routes: HandlerRoute[];
} {
  const { secretKey } = deps;

  const listNotificationDeliveries: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      forbidSuperadmin(user);
      const em: EntityManager = req.authEm!;
      const { page, pageSize } = getPageParams(req);
      const alarmId = typeof req.query.alarm_id === "string" ? req.query.alarm_id : undefined;
      const notifierId =
        typeof req.query.notifier_id === "string" ? req.query.notifier_id : undefined;

      const scope = await getAccessibleScope(em, user.id);
      const scopeIds = [...scope];
      const { sql, params } = buildOwnerSql(scopeIds, { alarmId, notifierId });

      const countRows = (await em
        .getConnection()
        .execute(`select count(*) as count from (${sql}) t`, params)) as Array<{ count: number }>;
      const total = Number(countRows[0]?.count ?? 0);

      const rows = (await em
        .getConnection()
        .execute(`${sql} order by nd.created_at desc limit ? offset ?`, [
          ...params,
          pageSize,
          (page - 1) * pageSize,
        ])) as OwnerRow[];

      const items = [];
      for (const row of rows) {
        if (row.owner_user_id === null) {
          continue;
        }
        const item = await withUserDek(em, row.owner_user_id, secretKey, async (ownerEm) => {
          const delivery = await ownerEm.findOne(NotificationDelivery, { id: row.id });
          if (delivery === null) {
            throw new OutOfScopeError();
          }
          return serializeDelivery(delivery);
        });
        items.push(item);
      }
      res.status(200).json({ items, total, page, page_size: pageSize });
    })().catch(next);
  };

  const getNotificationDelivery: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      forbidSuperadmin(user);
      const em: EntityManager = req.authEm!;
      const deliveryId = String(req.params.delivery_id);

      const scope = await getAccessibleScope(em, user.id);
      const scopeIds = [...scope];
      const { sql, params } = buildOwnerSql(scopeIds, { deliveryId });
      const rows = (await em.getConnection().execute(sql, params)) as OwnerRow[];
      const row = rows[0];
      if (row === undefined || row.owner_user_id === null) {
        throw new OutOfScopeError();
      }

      const view = await withUserDek(em, row.owner_user_id, secretKey, async (ownerEm) => {
        const delivery = await ownerEm.findOne(NotificationDelivery, { id: deliveryId });
        if (delivery === null) {
          throw new OutOfScopeError();
        }
        return serializeDelivery(delivery);
      });
      res.status(200).json(view);
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/notification-deliveries", listNotificationDeliveries),
      route("get", "/api/v1/notification-deliveries/:delivery_id", getNotificationDelivery),
    ],
  };
}
