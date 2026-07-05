/**
 * Shared types for the alarm engine port (`manifold.alarm_engine.*` +
 * `manifold.domain.alarm_evaluator.AlarmEvaluatorService`, Phase E task 5).
 */

/** A stored alarm condition tree: `{op: "AND"|"OR"|"NOT", args: [...]}` or a leaf `{op, field, value}`. */
export interface ConditionNode {
  op?: string;
  args?: ConditionNode[];
  field?: string | null;
  value?: unknown;
}

/**
 * Evaluation context. Keys are deliberately snake_case (`sync_run`, `provider_connection`), NOT
 * this repo's usual camelCase convention -- these are data-plane lookup keys referenced by
 * `field` dot-paths inside user-authored condition JSON stored in the DB (e.g.
 * `"account.balance"`, `"sync_run.status"`). Renaming them would silently break every
 * already-stored Python-era alarm condition at cutover (no data migration, per ADR #5).
 */
export interface EvalContext {
  account: {
    id: string;
    balance: unknown;
    currency: string | null;
  };
  sync_run: {
    status: string | null;
    error_code: string | null;
  };
  provider_connection: {
    auth_status: string | null;
    consent_expires_at: Date | null;
  };
  [key: string]: unknown;
}

export type PredicateFn = (actual: unknown, expected: unknown, context: EvalContext) => boolean;

/** Port of Python's `ValueError("Unsupported operator: ...")`. */
export class UnsupportedOperatorError extends Error {
  constructor(op: string) {
    super(`Unsupported operator: ${op}`);
    this.name = "UnsupportedOperatorError";
  }
}
