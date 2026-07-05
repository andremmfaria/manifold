/**
 * Phase F1 "alarms" resource-group handler module -- port of `api/alarms.py` (10 operations).
 * Pure HTTP plumbing over the already-built `domain/alarm-engine/*` (Phase E): this module never
 * reimplements condition evaluation, the state machine, or condition-version bumping -- it only
 * does scope/ownership checks, request/response shaping, and CRUD over the 7-table alarm group.
 *
 * Ground-truth delta, flagged per this task's instructions (plan text vs. live Python source):
 * the plan (`manifold-design-migration.md` §8 Phase F0 task 4) lists "evaluate-now" among the
 * `require_superadmin`-gated handler groups, worded ambiguously enough to read as "maybe scoped to
 * the caller instead". The live Python source (`api/alarms.py::evaluate_alarms_now`) resolves this
 * unambiguously: `Depends(require_superadmin)`, no scope filtering at all -- it just
 * `evaluate_all_alarms.kiq()`s the global cron task for every owner's every active alarm. No
 * conflict with the plan text here (both agree on superadmin-only), so `evaluateAlarmsNow` below
 * is superadmin-gated and enqueues via `jobsClient.triggerEvaluateAllAlarms()` (the on-demand
 * queue-producer seam `jobs/client.ts` itself documents as this exact route's consumer), NOT an
 * inline, caller-scoped evaluation -- running the evaluator inline here would bypass the typed
 * jobs-client entirely, contradicting the plan's C-1 rule ("HTTP handlers ... do not talk to BullMQ
 * directly ... enqueue via a typed jobs-client module ... covering ... evaluate-now").
 * `domain/alarm-engine/evaluator-service.ts::evaluateAlarm` (which calls
 * `jobsClient.dispatchAlarmNotifications` on a qualifying transition) is exercised directly by this
 * module's own test file to cover the golden-24-style "evaluator enqueues on transition" case,
 * since that wiring lives in the domain layer, not behind this HTTP route.
 */
import type { RequestHandler } from "express";
import type { EntityManager } from "@mikro-orm/core";

import { requireSuperadmin } from "../middleware/auth.js";
import { ForbiddenError, OutOfScopeError } from "../auth/errors.js";
import { assertInScope, getAccessibleScope, resolveOwnerUserId } from "../auth/scope.js";
import { withUserDek } from "../auth/dek.js";
import { planConditionUpdate } from "../domain/alarm-engine/condition-versioning.js";
import { Account } from "../entities/accounts.js";
import { User } from "../entities/users.js";
import {
  AlarmAccountAssignment,
  AlarmDefinition,
  AlarmDefinitionVersion,
  AlarmEvaluationResult,
  AlarmFiringEvent,
  AlarmNotifierAssignment,
  AlarmState,
  NotifierConfig,
} from "../entities/alarms.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

/** Generic `{status, code}` shape `middleware/error-handler.ts::authErrorHandler` maps generically
 *  -- used for every hand-rolled business-rule 422/409 in this module (Python's ad hoc
 *  `HTTPException(status_code, detail={"error": ...})` calls have no dedicated class either). */
class AlarmHttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.name = "AlarmHttpError";
    this.status = status;
    this.code = code;
  }
}


/** Port of `alarms.py::_dedupe_ids` -- `dict.fromkeys` order-preserving dedup; `Set` iteration
 *  order in JS is insertion order too, so this is an exact behavioral match. */
function dedupeIds(values: string[]): string[] {
  return [...new Set(values)];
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

/** Port of `alarms.py::_parse_mute_until` -- an ISO-8601 string with an explicit UTC offset (a
 *  naive datetime is a 422, matching the contract's own field description). */
function parseMuteUntil(value: string): Date {
  const trimmed = value.trim();
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(trimmed)) {
    throw new AlarmHttpError(422, "invalid_mute_until");
  }
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    throw new AlarmHttpError(422, "invalid_mute_until");
  }
  return date;
}

// ---- ownership/scope resolution (phase 1: unencrypted id/user columns only) -------------------

async function findAlarmOwnerId(em: EntityManager, alarmId: string): Promise<string | null> {
  const row = await em.findOne(AlarmDefinition, { id: alarmId } as never, {
    fields: ["id", "user"],
  });
  return row === null ? null : resolveOwnerUserId(row);
}

/** Port of `alarms.py::_alarm_or_404` + `_check_access` combined -- both raise the identical
 *  `404 {"error": "not_found"}` shape for "doesn't exist" and "exists but out of scope". Unlike
 *  `notifiers.ts`'s equivalent, alarm reads AND writes both go through this one helper with no
 *  separate exact-owner check, so `level` is a required parameter threaded from each caller
 *  (`"R"` for getAlarm/getAlarmHistory/getAlarmFirings, `"RW"` for updateAlarm/deleteAlarm/
 *  muteAlarm/unmuteAlarm) rather than hardcoded. */
async function requireAlarmInScope(
  em: EntityManager,
  currentUserId: string,
  alarmId: string,
  level: "R" | "RW",
): Promise<string> {
  const ownerId = await findAlarmOwnerId(em, alarmId);
  if (ownerId === null) {
    throw new OutOfScopeError();
  }
  const scope = await getAccessibleScope(em, currentUserId, "alarms", level);
  assertInScope(scope, ownerId);
  return ownerId;
}

// ---- account_id / notifier_id validation (port of alarms.py's two _validate_* helpers) --------

async function validateAccountIds(
  em: EntityManager,
  ownerUserId: string,
  accountIds: string[],
): Promise<string[]> {
  const ids = dedupeIds(accountIds);
  if (ids.length === 0) {
    throw new AlarmHttpError(422, "account_ids_required");
  }
  const found = await em.find(Account, { id: { $in: ids }, user: ownerUserId } as never, {
    fields: ["id"],
  });
  if (found.length !== ids.length) {
    throw new AlarmHttpError(422, "invalid_account_ids");
  }
  return ids;
}

async function validateNotifierIds(
  em: EntityManager,
  ownerUserId: string,
  notifierIds: string[],
): Promise<string[]> {
  const ids = dedupeIds(notifierIds);
  if (ids.length === 0) {
    return [];
  }
  const found = await em.find(NotifierConfig, { id: { $in: ids }, user: ownerUserId } as never, {
    fields: ["id"],
  });
  if (found.length !== ids.length) {
    throw new AlarmHttpError(422, "invalid_notifier_ids");
  }
  return ids;
}

async function replaceAccountAssignments(
  em: EntityManager,
  alarm: AlarmDefinition,
  accountIds: string[],
): Promise<void> {
  await em.nativeDelete(AlarmAccountAssignment, { alarm: alarm.id } as never);
  for (const accountId of accountIds) {
    em.create(AlarmAccountAssignment, { alarm, account: em.getReference(Account, accountId) });
  }
}

async function replaceNotifierAssignments(
  em: EntityManager,
  alarm: AlarmDefinition,
  notifierIds: string[],
): Promise<void> {
  await em.nativeDelete(AlarmNotifierAssignment, { alarm: alarm.id } as never);
  for (const notifierId of notifierIds) {
    em.create(AlarmNotifierAssignment, {
      alarm,
      notifier: em.getReference(NotifierConfig, notifierId),
    });
  }
}

async function loadAccountIds(em: EntityManager, alarmId: string): Promise<string[]> {
  const rows = await em.find(AlarmAccountAssignment, { alarm: alarmId } as never, {
    fields: ["account"],
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => row.account.id);
}

async function loadNotifierIds(em: EntityManager, alarmId: string): Promise<string[]> {
  const rows = await em.find(AlarmNotifierAssignment, { alarm: alarmId } as never, {
    fields: ["notifier"],
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => row.notifier.id);
}

function serializeAlarm(
  alarm: AlarmDefinition,
  state: AlarmState | null,
  accountIds: string[],
  notifierIds: string[],
) {
  return {
    id: alarm.id,
    user_id: alarm.user.id,
    name: alarm.name,
    condition: (alarm.condition ?? {}) as Record<string, never>,
    condition_version: alarm.conditionVersion,
    status: alarm.status,
    repeat_count: alarm.repeatCount,
    for_duration_minutes: alarm.forDurationMinutes,
    cooldown_minutes: alarm.cooldownMinutes,
    notify_on_resolve: alarm.notifyOnResolve,
    account_ids: accountIds,
    notifier_ids: notifierIds,
    state: state?.state ?? "ok",
    mute_until: iso(state?.muteUntil),
    last_evaluated_at: iso(state?.lastEvaluatedAt),
    last_fired_at: iso(state?.lastFiredAt),
    created_at: alarm.createdAt.toISOString(),
    updated_at: alarm.updatedAt.toISOString(),
  };
}

/** Loads state + account/notifier ids and serializes -- the one entry point every op below uses
 *  once it has an `AlarmDefinition` loaded under the right owner's DEK context. */
async function buildAlarmView(em: EntityManager, alarm: AlarmDefinition) {
  const [state, accountIds, notifierIds] = await Promise.all([
    em.findOne(AlarmState, { alarm: alarm.id } as never),
    loadAccountIds(em, alarm.id),
    loadNotifierIds(em, alarm.id),
  ]);
  return serializeAlarm(alarm, state, accountIds, notifierIds);
}

export function createAlarmsHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { secretKey, jobsClient } = deps;

  const listAlarms: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const { page, pageSize } = getPageParams(req);

      const scope = await getAccessibleScope(em, user.id, "alarms", "R");
      const scopeIds = [...scope];
      const total = await em.count(AlarmDefinition, { user: { $in: scopeIds } } as never);
      const pageRows = await em.find(AlarmDefinition, { user: { $in: scopeIds } } as never, {
        fields: ["id", "user"],
        orderBy: { createdAt: "desc" },
        offset: (page - 1) * pageSize,
        limit: pageSize,
      });

      const items = [];
      for (const row of pageRows) {
        const ownerId = resolveOwnerUserId(row)!;
        const item = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
          const alarm = await ownerEm.findOne(AlarmDefinition, { id: row.id });
          if (alarm === null) {
            throw new OutOfScopeError();
          }
          return buildAlarmView(ownerEm, alarm);
        });
        items.push(item);
      }
      res.status(200).json({ items, total, page, page_size: pageSize });
    })().catch(next);
  };

  const createAlarm: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const body = req.body as {
        name: string;
        condition: unknown;
        account_ids: string[];
        notifier_ids?: string[];
        repeat_count?: number;
        for_duration_minutes?: number;
        cooldown_minutes?: number;
        notify_on_resolve?: boolean;
      };
      const accountIds = await validateAccountIds(em, user.id, body.account_ids);
      const notifierIds = await validateNotifierIds(em, user.id, body.notifier_ids ?? []);

      const view = await withUserDek(em, user.id, secretKey, async (ownerEm) => {
        const alarm = ownerEm.create(AlarmDefinition, {
          user: ownerEm.getReference(User, user.id),
          name: body.name,
          condition: body.condition,
          conditionVersion: 1,
          status: "active",
          repeatCount: body.repeat_count ?? 1,
          forDurationMinutes: body.for_duration_minutes ?? 0,
          cooldownMinutes: body.cooldown_minutes ?? 60,
          notifyOnResolve: body.notify_on_resolve ?? false,
        });
        await ownerEm.flush();
        ownerEm.create(AlarmState, { alarm, state: "ok", consecutiveTrue: 0 });
        await replaceAccountAssignments(ownerEm, alarm, accountIds);
        await replaceNotifierAssignments(ownerEm, alarm, notifierIds);
        await ownerEm.flush();
        return buildAlarmView(ownerEm, alarm);
      });
      res.status(201).json(view);
    })().catch(next);
  };

  const getAlarm: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const alarmId = String(req.params.alarm_id);
      const ownerId = await requireAlarmInScope(em, user.id, alarmId, "R");
      const view = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const alarm = await ownerEm.findOne(AlarmDefinition, { id: alarmId });
        if (alarm === null) {
          throw new OutOfScopeError();
        }
        return buildAlarmView(ownerEm, alarm);
      });
      res.status(200).json(view);
    })().catch(next);
  };

  const updateAlarm: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const alarmId = String(req.params.alarm_id);
      const ownerId = await requireAlarmInScope(em, user.id, alarmId, "RW");
      const body = req.body as {
        name?: string;
        condition?: unknown;
        account_ids?: string[];
        notifier_ids?: string[];
        repeat_count?: number;
        for_duration_minutes?: number;
        cooldown_minutes?: number;
        notify_on_resolve?: boolean;
        status?: string;
      };
      const accountIds =
        body.account_ids !== undefined
          ? await validateAccountIds(em, ownerId, body.account_ids)
          : undefined;
      const notifierIds =
        body.notifier_ids !== undefined
          ? await validateNotifierIds(em, ownerId, body.notifier_ids)
          : undefined;

      const view = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const alarm = await ownerEm.findOne(AlarmDefinition, { id: alarmId });
        if (alarm === null) {
          throw new OutOfScopeError();
        }
        if (body.name !== undefined) {
          alarm.name = body.name;
        }
        if (body.condition !== undefined) {
          // Golden case 23 -- condition-versioning owned by `domain/alarm-engine`, not re-derived here.
          const plan = planConditionUpdate(
            { condition: alarm.condition, conditionVersion: alarm.conditionVersion },
            body.condition,
          );
          if (plan.versionSnapshot !== null) {
            ownerEm.create(AlarmDefinitionVersion, {
              alarmDefinition: alarm,
              version: plan.versionSnapshot.version,
              condition: plan.versionSnapshot.condition,
              changedAt: new Date(),
            });
          }
          alarm.condition = plan.nextCondition;
          alarm.conditionVersion = plan.nextConditionVersion;
        }
        if (body.repeat_count !== undefined) {
          alarm.repeatCount = body.repeat_count;
        }
        if (body.for_duration_minutes !== undefined) {
          alarm.forDurationMinutes = body.for_duration_minutes;
        }
        if (body.cooldown_minutes !== undefined) {
          alarm.cooldownMinutes = body.cooldown_minutes;
        }
        if (body.notify_on_resolve !== undefined) {
          alarm.notifyOnResolve = body.notify_on_resolve;
        }
        if (body.status !== undefined) {
          alarm.status = body.status;
        }
        if (accountIds !== undefined) {
          await replaceAccountAssignments(ownerEm, alarm, accountIds);
        }
        if (notifierIds !== undefined) {
          await replaceNotifierAssignments(ownerEm, alarm, notifierIds);
        }
        await ownerEm.flush();
        return buildAlarmView(ownerEm, alarm);
      });
      res.status(200).json(view);
    })().catch(next);
  };

  /** NOTE (contract, not this port's choice): a soft delete -- sets `status="archived"` and
   *  returns the full `Alarm` with 200, per `generated/api-types.d.ts`'s doc comment on this route,
   *  not 204/empty like most other `delete*` operations. */
  const deleteAlarm: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const alarmId = String(req.params.alarm_id);
      const ownerId = await requireAlarmInScope(em, user.id, alarmId, "RW");
      const view = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const alarm = await ownerEm.findOne(AlarmDefinition, { id: alarmId });
        if (alarm === null) {
          throw new OutOfScopeError();
        }
        alarm.status = "archived";
        await ownerEm.flush();
        return buildAlarmView(ownerEm, alarm);
      });
      res.status(200).json(view);
    })().catch(next);
  };

  const muteAlarm: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const alarmId = String(req.params.alarm_id);
      const ownerId = await requireAlarmInScope(em, user.id, alarmId, "RW");
      const body = req.body as { mute_until: string };
      const muteUntil = parseMuteUntil(body.mute_until);

      const view = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const alarm = await ownerEm.findOne(AlarmDefinition, { id: alarmId });
        if (alarm === null) {
          throw new OutOfScopeError();
        }
        let state = await ownerEm.findOne(AlarmState, { alarm: alarmId } as never);
        if (state === null) {
          state = ownerEm.create(AlarmState, { alarm, state: "ok", consecutiveTrue: 0 });
          await ownerEm.flush();
        }
        state.state = "muted";
        state.muteUntil = muteUntil;
        await ownerEm.flush();
        return buildAlarmView(ownerEm, alarm);
      });
      res.status(200).json(view);
    })().catch(next);
  };

  const unmuteAlarm: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const alarmId = String(req.params.alarm_id);
      const ownerId = await requireAlarmInScope(em, user.id, alarmId, "RW");

      const view = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const alarm = await ownerEm.findOne(AlarmDefinition, { id: alarmId });
        if (alarm === null) {
          throw new OutOfScopeError();
        }
        let state = await ownerEm.findOne(AlarmState, { alarm: alarmId } as never);
        if (state === null) {
          state = ownerEm.create(AlarmState, { alarm, state: "ok", consecutiveTrue: 0 });
          await ownerEm.flush();
        }
        state.state = "ok";
        state.muteUntil = null;
        await ownerEm.flush();
        return buildAlarmView(ownerEm, alarm);
      });
      res.status(200).json(view);
    })().catch(next);
  };

  const getAlarmHistory: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const alarmId = String(req.params.alarm_id);
      const ownerId = await requireAlarmInScope(em, user.id, alarmId, "R");
      const { page, pageSize } = getPageParams(req);

      const result = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const total = await ownerEm.count(AlarmEvaluationResult, { alarm: alarmId } as never);
        const rows = await ownerEm.find(AlarmEvaluationResult, { alarm: alarmId } as never, {
          orderBy: [{ evaluatedAt: "desc" }, { createdAt: "desc" }],
          offset: (page - 1) * pageSize,
          limit: pageSize,
        });
        const items = rows.map((item) => ({
          id: item.id,
          evaluated_at: item.evaluatedAt.toISOString(),
          result: item.result,
          previous_state: item.previousState ?? undefined,
          new_state: item.newState ?? undefined,
          explanation: item.explanation ?? undefined,
          created_at: item.createdAt.toISOString(),
        }));
        return { items, total };
      });
      res.status(200).json({ ...result, page, page_size: pageSize });
    })().catch(next);
  };

  const getAlarmFirings: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const alarmId = String(req.params.alarm_id);
      const ownerId = await requireAlarmInScope(em, user.id, alarmId, "R");
      const { page, pageSize } = getPageParams(req);

      const result = await withUserDek(em, ownerId, secretKey, async (ownerEm) => {
        const total = await ownerEm.count(AlarmFiringEvent, { alarm: alarmId } as never);
        const rows = await ownerEm.find(AlarmFiringEvent, { alarm: alarmId } as never, {
          orderBy: { createdAt: "desc" },
          offset: (page - 1) * pageSize,
          limit: pageSize,
        });
        const items = rows.map((item) => ({
          id: item.id,
          alarm_id: alarmId,
          fired_at: iso(item.firedAt),
          resolved_at: iso(item.resolvedAt),
          explanation: item.explanation ?? undefined,
          notifications_sent: item.notificationsSent,
          created_at: item.createdAt.toISOString(),
        }));
        return { items, total };
      });
      res.status(200).json({ ...result, page, page_size: pageSize });
    })().catch(next);
  };

  /** Superadmin-only, no scope filtering (matches `api/alarms.py::evaluate_alarms_now` exactly) --
   *  enqueues the on-demand global `evaluate_all_alarms` trigger via the typed jobs client. Never
   *  runs `domain/alarm-engine`'s evaluator inline (see this module's top doc comment). */
  const evaluateAlarmsNow: RequestHandler = (req, res, next) => {
    void (async () => {
      await jobsClient.triggerEvaluateAllAlarms();
      res.status(202).json({ status: "queued" });
    })().catch(next);
  };

  return {
    routes: [
      route("post", "/api/v1/alarms/evaluate", requireSuperadmin, evaluateAlarmsNow),
      route("get", "/api/v1/alarms", listAlarms),
      route("post", "/api/v1/alarms", createAlarm),
      route("get", "/api/v1/alarms/:alarm_id", getAlarm),
      route("patch", "/api/v1/alarms/:alarm_id", updateAlarm),
      route("delete", "/api/v1/alarms/:alarm_id", deleteAlarm),
      route("get", "/api/v1/alarms/:alarm_id/firings", getAlarmFirings),
      route("get", "/api/v1/alarms/:alarm_id/history", getAlarmHistory),
      route("post", "/api/v1/alarms/:alarm_id/mute", muteAlarm),
      route("post", "/api/v1/alarms/:alarm_id/unmute", unmuteAlarm),
    ],
  };
}
