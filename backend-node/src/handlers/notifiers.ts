/**
 * Phase F1 "notifiers" resource-group handler module -- port of `api/notifiers.py` (7 operations,
 * excluding its legacy duplicate `GET /notification-deliveries` route, which the TypeSpec contract
 * does not define -- see `handlers/notification-deliveries.ts` for that resource group's real
 * home).
 *
 * `validate_config` per notifier type (4 channels) is hand-rolled here, matching each channel
 * implementation's own rule exactly (`notifiers/{email,webhook,slack,telegram}.py`):
 *   - email:    `to_address` required
 *   - webhook:  `url` required
 *   - slack:    `webhook_url` required
 *   - telegram: `bot_token` AND `chat_id` required (both errors can appear together)
 * The 5th Python-side rule -- an unknown `type` string is a 422 `invalid_notifier_type` -- is
 * unreachable here: the contract's `NotifierType` enum (`"email"|"webhook"|"slack"|"telegram"`)
 * already rejects any other value at the `express-openapi-validator` layer before this handler
 * runs, so no `default` branch below needs to raise it.
 *
 * `testNotifier` IS a real dispatch-integration concern (send an actual test notification through
 * the channel). The first pass of this handler defined a local `NotifierDispatchService` seam with
 * a not-implemented default (always "not delivered"), since `notifiers/dispatcher.ts` (owned by a
 * concurrent Phase F2.3 agent) did not exist yet. It has since landed a complete, tested
 * `NotifierDispatcher` (channel registry, per-attempt retry with backoff, delivery-row bookkeeping)
 * whose `dispatchTest(notifierId, ownerUserId)` method is a byte-exact match for the seam's shape --
 * this handler now constructs the real dispatcher per-request and calls that directly. The seam
 * interface/default have been removed as superseded, not left as an unused alternate path.
 */
import type { RequestHandler } from "express";
import type { EntityManager } from "@mikro-orm/core";

import { ForbiddenError, OutOfScopeError } from "../auth/errors.js";
import { assertInScope, getAccessibleScope, resolveOwnerUserId } from "../auth/scope.js";
import { withUserDek } from "../auth/dek.js";
import { User } from "../entities/users.js";
import {
  AlarmNotifierAssignment,
  NotificationDelivery,
  NotifierConfig,
} from "../entities/alarms.js";
import { NotifierDispatcher } from "../notifiers/dispatcher.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

class NotifierHttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.name = "NotifierHttpError";
    this.status = status;
    this.code = code;
  }
}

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

// ---- per-type validate_config port (notifiers/{email,webhook,slack,telegram}.py) --------------

function validateNotifierConfig(type: string, config: Record<string, unknown>): string[] {
  switch (type) {
    case "email":
      return config.to_address ? [] : ["missing_to_address"];
    case "webhook":
      return config.url ? [] : ["missing_url"];
    case "slack":
      return config.webhook_url ? [] : ["missing_webhook_url"];
    case "telegram": {
      const errors: string[] = [];
      if (!config.bot_token) errors.push("missing_bot_token");
      if (!config.chat_id) errors.push("missing_chat_id");
      return errors;
    }
    default:
      // Unreachable at the HTTP layer -- contract's `NotifierType` enum already excludes this.
      return [];
  }
}

// ---- ownership/scope resolution -----------------------------------------------------------

async function findNotifierOwnerId(em: EntityManager, notifierId: string): Promise<string | null> {
  const row = await em.findOne(NotifierConfig, { id: notifierId } as never, {
    fields: ["id", "user"],
  });
  return row === null ? null : resolveOwnerUserId(row);
}

/** Port of `notifiers.py::_notifier_owner_or_404` + `_check_scope` combined. */
async function requireNotifierScope(
  em: EntityManager,
  currentUserId: string,
  notifierId: string,
): Promise<string> {
  const ownerId = await findNotifierOwnerId(em, notifierId);
  if (ownerId === null) {
    throw new OutOfScopeError();
  }
  const scope = await getAccessibleScope(em, currentUserId);
  assertInScope(scope, ownerId);
  return ownerId;
}

/** Port of `notifiers.py::_require_owner` -- update/delete/test additionally require the EXACT
 *  owner (not merely "in scope" via an `AccountAccess` peer grant). */
function requireExactOwner(currentUserId: string, ownerId: string): void {
  if (currentUserId !== ownerId) {
    throw new ForbiddenError("forbidden");
  }
}

function serializeNotifier(notifier: NotifierConfig) {
  return {
    id: notifier.id,
    user_id: notifier.user.id,
    name: notifier.name,
    type: notifier.type,
    is_enabled: notifier.isEnabled,
    config: (notifier.config ?? {}) as Record<string, never>,
    created_at: notifier.createdAt.toISOString(),
    updated_at: notifier.updatedAt.toISOString(),
  };
}

/** Duplicated in `handlers/notification-deliveries.ts` -- matches Python's own duplication of
 *  `_serialize_delivery` verbatim across `notifiers.py`/`notification_deliveries.py`, not a
 *  shortcut: each resource-group module stays independently testable/self-contained. */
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

export function createNotifiersHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { secretKey } = deps;

  const listNotifiers: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      forbidSuperadmin(user);
      const em = req.authEm!;
      const { page, pageSize } = getPageParams(req);

      const scope = await getAccessibleScope(em, user.id);
      const scopeIds = [...scope];
      const total = await em.count(NotifierConfig, { user: { $in: scopeIds } } as never);
      const pageRows = await em.find(NotifierConfig, { user: { $in: scopeIds } } as never, {
        fields: ["id", "user"],
        orderBy: { createdAt: "desc" },
        offset: (page - 1) * pageSize,
        limit: pageSize,
      });

      const items = [];
      for (const row of pageRows) {
        const ownerId = resolveOwnerUserId(row)!;
        const item = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
          const notifier = await ownerEm.findOne(NotifierConfig, { id: row.id });
          if (notifier === null) {
            throw new OutOfScopeError();
          }
          return serializeNotifier(notifier);
        });
        items.push(item);
      }
      res.status(200).json({ items, total, page, page_size: pageSize });
    })().catch(next);
  };

  const createNotifier: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      forbidSuperadmin(user);
      const em = req.authEm!;
      const body = req.body as {
        name: string;
        type: string;
        config?: Record<string, unknown>;
        is_enabled?: boolean;
      };
      const config = body.config ?? {};
      const errors = validateNotifierConfig(body.type, config);
      if (errors.length > 0) {
        res.status(422).json({ detail: { error: "invalid_config", fields: errors } });
        return;
      }

      const view = await withUserDek(em, user.id, secretKey, async (ownerEm) => {
        const notifier = ownerEm.create(NotifierConfig, {
          user: ownerEm.getReference(User, user.id),
          name: body.name,
          type: body.type,
          config,
          isEnabled: body.is_enabled ?? true,
        });
        await ownerEm.flush();
        return serializeNotifier(notifier);
      });
      res.status(201).json(view);
    })().catch(next);
  };

  const getNotifier: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      forbidSuperadmin(user);
      const em = req.authEm!;
      const notifierId = String(req.params.notifier_id);
      const ownerId = await requireNotifierScope(em, user.id, notifierId);
      const view = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const notifier = await ownerEm.findOne(NotifierConfig, { id: notifierId });
        if (notifier === null) {
          throw new OutOfScopeError();
        }
        return serializeNotifier(notifier);
      });
      res.status(200).json(view);
    })().catch(next);
  };

  const updateNotifier: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      forbidSuperadmin(user);
      const em = req.authEm!;
      const notifierId = String(req.params.notifier_id);
      const ownerId = await requireNotifierScope(em, user.id, notifierId);
      requireExactOwner(user.id, ownerId);
      const body = req.body as {
        name?: string;
        config?: Record<string, unknown>;
        is_enabled?: boolean;
      };

      const result = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const notifier = await ownerEm.findOne(NotifierConfig, { id: notifierId });
        if (notifier === null) {
          throw new OutOfScopeError();
        }
        const nextConfig =
          body.config !== undefined
            ? body.config
            : ((notifier.config ?? {}) as Record<string, unknown>);
        const errors = validateNotifierConfig(notifier.type, nextConfig);
        if (errors.length > 0) {
          return { kind: "invalid" as const, errors };
        }
        if (body.name !== undefined) {
          notifier.name = body.name;
        }
        if (body.config !== undefined) {
          notifier.config = nextConfig;
        }
        if (body.is_enabled !== undefined) {
          notifier.isEnabled = body.is_enabled;
        }
        await ownerEm.flush();
        return { kind: "ok" as const, view: serializeNotifier(notifier) };
      });
      if (result.kind === "invalid") {
        res.status(422).json({ detail: { error: "invalid_config", fields: result.errors } });
        return;
      }
      res.status(200).json(result.view);
    })().catch(next);
  };

  /** NOTE (contract): 200 `{deleted:true}` (`DeletedResponse`), not 204 -- see
   *  `generated/api-types.d.ts`'s doc comment on this route. Also 409s if the notifier is still
   *  assigned to any `active`-status alarm (Python's `linked_to_active_alarms` check). */
  const deleteNotifier: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      forbidSuperadmin(user);
      const em = req.authEm!;
      const notifierId = String(req.params.notifier_id);
      const ownerId = await requireNotifierScope(em, user.id, notifierId);
      requireExactOwner(user.id, ownerId);

      const activeCount = await em.count(AlarmNotifierAssignment, {
        notifier: notifierId,
        alarm: { status: "active" },
      } as never);
      if (activeCount > 0) {
        throw new NotifierHttpError(409, "linked_to_active_alarms");
      }

      await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const notifier = await ownerEm.findOne(NotifierConfig, { id: notifierId });
        if (notifier === null) {
          throw new OutOfScopeError();
        }
        await ownerEm.nativeDelete(AlarmNotifierAssignment, { notifier: notifierId } as never);
        ownerEm.remove(notifier);
        await ownerEm.flush();
      });
      res.status(200).json({ deleted: true });
    })().catch(next);
  };

  const testNotifier: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      forbidSuperadmin(user);
      const em = req.authEm!;
      const notifierId = String(req.params.notifier_id);
      const ownerId = await requireNotifierScope(em, user.id, notifierId);
      requireExactOwner(user.id, ownerId);
      const dispatcher = new NotifierDispatcher(em, { secretKey });
      const result = await dispatcher.dispatchTest(notifierId, ownerId);
      res.status(200).json({ ok: result.delivered });
    })().catch(next);
  };

  const listNotifierDeliveries: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      forbidSuperadmin(user);
      const em = req.authEm!;
      const notifierId = String(req.params.notifier_id);
      const ownerId = await requireNotifierScope(em, user.id, notifierId);
      const { page, pageSize } = getPageParams(req);

      const result = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const total = await ownerEm.count(NotificationDelivery, { notifier: notifierId } as never);
        const rows = await ownerEm.find(NotificationDelivery, { notifier: notifierId } as never, {
          orderBy: { createdAt: "desc" },
          offset: (page - 1) * pageSize,
          limit: pageSize,
        });
        return { items: rows.map(serializeDelivery), total };
      });
      res.status(200).json({ ...result, page, page_size: pageSize });
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/notifiers", listNotifiers),
      route("post", "/api/v1/notifiers", createNotifier),
      route("get", "/api/v1/notifiers/:notifier_id", getNotifier),
      route("patch", "/api/v1/notifiers/:notifier_id", updateNotifier),
      route("delete", "/api/v1/notifiers/:notifier_id", deleteNotifier),
      route("get", "/api/v1/notifiers/:notifier_id/deliveries", listNotifierDeliveries),
      route("post", "/api/v1/notifiers/:notifier_id/test", testNotifier),
    ],
  };
}
