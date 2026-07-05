import { Decimal } from "decimal.js";

import type { EvalContext } from "./types.js";

export interface AccountEvaluation {
  accountId: string;
  result: boolean;
  context: EvalContext;
  explanation: string;
}

export interface AggregateResult {
  result: boolean;
  explanation: string;
  contextSnapshot: unknown;
}

/**
 * Node port of `AlarmEvaluatorService._aggregate_evaluations` (`domain/alarm_evaluator.py`):
 * OR-across-assigned-accounts. If ANY assigned account's condition evaluates true, the alarm's
 * aggregate result is true; the explanation is the `" OR "`-joined explanations of whichever
 * accounts matched (or, if none matched, of every account, matching the Python "matched or
 * evaluations" fallback exactly).
 */
export function aggregateEvaluations(evaluations: AccountEvaluation[]): AggregateResult {
  if (evaluations.length === 0) {
    return {
      result: false,
      explanation: "No assigned accounts.",
      contextSnapshot: { account: null, evaluations: [] },
    };
  }

  const matched = evaluations.filter((item) => item.result);
  const selected = matched.length > 0 ? matched[0]! : evaluations[0]!;
  const explanationParts = matched.length > 0 ? matched : evaluations;

  return {
    result: matched.length > 0,
    explanation: explanationParts.map((item) => String(item.explanation)).join(" OR "),
    contextSnapshot: {
      account_id: selected.accountId,
      account: serializeJson(selected.context),
      evaluations: evaluations.map((item) => ({
        account_id: item.accountId,
        result: item.result,
        explanation: item.explanation,
      })),
    },
  };
}

/**
 * Port of `AlarmEvaluatorService._serialize_json`: Decimal -> decimal string (never through
 * `Number`, same precision reasoning as `EncryptedDecimalType`), Date -> ISO string, deep
 * dict/list/tuple recursion, everything else passed through unchanged.
 *
 * Deviation note: `Date#toISOString()` (`...T00:00:00.000Z`) is not byte-identical to Python's
 * `datetime.isoformat()` (`...T00:00:00+00:00`, no milliseconds unless the value has microseconds)
 * -- both are used only inside a JSON snapshot column for human/debug inspection, never compared
 * or re-parsed against a fixed format elsewhere in this engine, so the differing string shape is
 * not load-bearing.
 */
export function serializeJson(value: unknown): unknown {
  if (value instanceof Decimal) return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => serializeJson(item));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = serializeJson(item);
    }
    return out;
  }
  return value;
}
