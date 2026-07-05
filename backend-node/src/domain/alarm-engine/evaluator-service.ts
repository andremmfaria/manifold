import type { EntityManager } from "@mikro-orm/core";

import { Account } from "../../entities/accounts.js";
import {
  AlarmAccountAssignment,
  AlarmDefinition,
  AlarmEvaluationResult,
  AlarmFiringEvent,
  AlarmState,
} from "../../entities/alarms.js";
import type { JobsClient } from "../../jobs/client.js";
import { aggregateEvaluations, serializeJson } from "./aggregate.js";
import { buildContext } from "./context.js";
import type { AccountEvaluation } from "./aggregate.js";
import { AlarmEvaluator } from "./condition-evaluator.js";
import { AlarmExplainer } from "./explainer.js";
import { AlarmStateMachine } from "./state-machine.js";
import type { ConditionNode } from "./types.js";

/**
 * Node port of `AlarmEvaluatorService._evaluate_alarm` (`domain/alarm_evaluator.py`), for a single
 * already-loaded active alarm. Deliberately does NOT port `evaluate_all_active` /
 * `_evaluate_user_alarms`'s per-user DEK-opening loop: that top-level cron/DEK-context wiring is
 * owned by Phase F0's `withUserDek` helper + Phase F2.4's BullMQ worker (per the plan's own
 * division: F0 owns per-owner DEK loops for "every background-job owner loop", F2.4 owns the
 * `evaluate_all_alarms` cron job itself). This function is the piece Phase F2.4 will call once
 * inside an already-open DEK context for one user's one alarm, same as Python's `_evaluate_alarm`
 * runs inside the `with EncryptionService().user_dek_context(dek):` block opened one level up by
 * `_evaluate_user_alarms`.
 *
 * Dispatch enqueue (C-6): on a qualifying notify-rule transition, this function calls
 * `jobsClient.dispatchAlarmNotifications` -- it never dispatches notifications inline or talks to
 * a queue broker directly, matching the plan's explicit "the evaluator never dispatches
 * notifications inline" requirement.
 */
export interface EvaluateAlarmResult {
  newState: string;
  shouldNotify: boolean;
  aggregateResult: boolean;
  evaluationRow: AlarmEvaluationResult;
  state: AlarmState;
  firingEvent: AlarmFiringEvent | null;
}

export async function evaluateAlarm(params: {
  em: EntityManager;
  alarm: AlarmDefinition;
  now: Date;
  jobsClient: JobsClient;
}): Promise<EvaluateAlarmResult> {
  const { em, alarm, now, jobsClient } = params;

  const assignments = await em.find(AlarmAccountAssignment, { alarm: alarm.id });
  const evaluator = new AlarmEvaluator();
  const explainer = new AlarmExplainer();
  const evaluations: AccountEvaluation[] = [];

  for (const assignment of assignments) {
    const account = await em.findOne(Account, { id: assignment.account.id });
    if (account === null) continue;
    const context = await buildContext(em, account);
    const condition = (alarm.condition ?? {}) as ConditionNode;
    const [result] = evaluator.evaluate(condition, context);
    const explanation = explainer.explain(condition, context, result);
    evaluations.push({ accountId: account.id, result, context, explanation });
  }

  const aggregate = aggregateEvaluations(evaluations);
  const currentState = await em.findOne(AlarmState, { alarm: alarm.id });

  const stateMachine = new AlarmStateMachine();
  const { newState, shouldNotify } = stateMachine.transition(
    {
      repeatCount: alarm.repeatCount,
      cooldownMinutes: alarm.cooldownMinutes,
      notifyOnResolve: alarm.notifyOnResolve,
    },
    currentState !== null
      ? {
          state: currentState.state,
          muteUntil: currentState.muteUntil ?? null,
          consecutiveTrue: currentState.consecutiveTrue,
          lastFiredAt: currentState.lastFiredAt ?? null,
        }
      : null,
    aggregate.result,
    now,
  );

  const evaluationRow = em.create(AlarmEvaluationResult, {
    alarm,
    evaluatedAt: now,
    result: aggregate.result,
    previousState: currentState !== null ? currentState.state : null,
    newState,
    conditionVersion: alarm.conditionVersion,
    contextSnapshot: serializeJson(aggregate.contextSnapshot),
    explanation: String(aggregate.explanation),
  });

  const previousStateRaw = currentState !== null ? currentState.state : "ok";
  const state = currentState ?? em.create(AlarmState, { alarm, state: "ok", consecutiveTrue: 0 });

  applyStateUpdate({
    state,
    previousState: previousStateRaw,
    newState,
    evalResult: aggregate.result,
    cooldownMinutes: alarm.cooldownMinutes,
    now,
    shouldNotify,
  });

  let firingEvent: AlarmFiringEvent | null = null;
  if (shouldNotify) {
    firingEvent = em.create(AlarmFiringEvent, {
      alarm,
      firedAt: newState === "firing" ? now : (state.lastFiredAt ?? null),
      resolvedAt: newState === "resolved" ? now : null,
      explanation: String(aggregate.explanation),
      conditionSnapshot: serializeJson(alarm.condition ?? {}),
      contextSnapshot: serializeJson(aggregate.contextSnapshot),
      notificationsSent: 0,
    });
    await em.flush();
    await jobsClient.dispatchAlarmNotifications({ alarmFiringEventId: firingEvent.id });
  }

  await em.flush();

  return {
    newState,
    shouldNotify,
    aggregateResult: aggregate.result,
    evaluationRow,
    state,
    firingEvent,
  };
}

/**
 * Node port of `AlarmEvaluatorService._apply_state_update` (`domain/alarm_evaluator.py`).
 *
 * IMPORTANT, verified against source: `previousState` here is the RAW previous
 * `AlarmState.state` value (e.g. it can literally be `"muted"`) -- NOT the same `previousState`
 * local variable `AlarmStateMachine.transition()` uses internally, which resets an
 * expired-mute's `"muted"` to `"ok"` purely for its own next-state/notify computation. Python's
 * `_evaluate_alarm` passes `current_state.state if current_state is not None else "ok"` into
 * `_apply_state_update` untouched by that reset, so e.g. the `previousState === "muted"` branches
 * below only ever see the raw value, and this function's own consecutive-true bookkeeping for a
 * still-active OR just-expired mute is intentionally distinct from the state machine's internal
 * view. Do not "simplify" this by threading the state machine's reset-adjusted previous state in
 * here instead -- that would change behavior, not just tidy it up.
 */
export function applyStateUpdate(params: {
  state: {
    state: string;
    consecutiveTrue: number;
    lastEvaluatedAt?: Date | null;
    muteUntil?: Date | null;
    lastResolvedAt?: Date | null;
    lastFiredAt?: Date | null;
  };
  previousState: string;
  newState: string;
  evalResult: boolean;
  cooldownMinutes: number;
  now: Date;
  shouldNotify: boolean;
}): void {
  const { state, previousState, newState, evalResult, cooldownMinutes, now, shouldNotify } = params;
  const previousConsecutive = state.consecutiveTrue || 0;

  state.state = newState;
  state.lastEvaluatedAt = now;

  if (newState === "muted") {
    // mirrors Python's `pass` -- mute_until is left untouched while still muted
  } else if (previousState === "muted") {
    state.muteUntil = null;
  }

  if (evalResult) {
    if (previousState === "pending" || previousState === "firing") {
      state.consecutiveTrue = previousConsecutive + 1;
    } else if (previousState === "resolved") {
      state.consecutiveTrue = 1;
    } else {
      state.consecutiveTrue = 1;
    }
  } else {
    state.consecutiveTrue = 0;
  }

  if (newState === "resolved") {
    state.lastResolvedAt = now;
  }

  if (shouldNotify && newState === "firing") {
    state.lastFiredAt = now;
  } else if (previousState === "muted" && newState === "firing" && cooldownMinutes <= 0) {
    state.lastFiredAt = now;
  }
}
