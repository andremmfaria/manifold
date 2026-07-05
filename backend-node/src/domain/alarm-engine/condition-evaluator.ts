import {
  evaluatePredicate,
  formatFieldValue,
  formatTargetValue,
  operatorSymbol,
  resolveField,
} from "./predicates.js";
import type { ConditionNode, EvalContext } from "./types.js";

/**
 * Node port of `manifold.alarm_engine.evaluator.AlarmEvaluator` (Python). Walks the AND/OR/NOT
 * condition tree; leaves are `{op, field, value}` (scalar `value`, NOT `args` -- verified against
 * source: only AND/OR/NOT carry `args`).
 */
export class AlarmEvaluator {
  evaluate(condition: ConditionNode, context: EvalContext): [boolean, string] {
    if (typeof condition !== "object" || condition === null) {
      throw new Error("Alarm condition must be an object");
    }
    const op = String(condition.op ?? "").toUpperCase();
    if (op === "AND") return this.evaluateAnd(condition, context);
    if (op === "OR") return this.evaluateOr(condition, context);
    if (op === "NOT") return this.evaluateNot(condition, context);
    return this.evaluateLeaf(op, condition, context);
  }

  private evaluateAnd(condition: ConditionNode, context: EvalContext): [boolean, string] {
    const args = this.requireArgs(condition);
    const results = args.map((arg) => this.evaluate(arg, context));
    const explanation = results.map(([, exp]) => this.wrap(exp)).join(" AND ");
    return [results.every(([result]) => result), explanation];
  }

  private evaluateOr(condition: ConditionNode, context: EvalContext): [boolean, string] {
    const args = this.requireArgs(condition);
    const results = args.map((arg) => this.evaluate(arg, context));
    const explanation = results.map(([, exp]) => this.wrap(exp)).join(" OR ");
    return [results.some(([result]) => result), explanation];
  }

  private evaluateNot(condition: ConditionNode, context: EvalContext): [boolean, string] {
    const args = this.requireArgs(condition);
    if (args.length !== 1) {
      throw new Error("NOT requires exactly one argument");
    }
    const [innerResult, innerExplanation] = this.evaluate(args[0]!, context);
    return [!innerResult, `NOT ${this.wrap(innerExplanation)}`];
  }

  private evaluateLeaf(
    op: string,
    condition: ConditionNode,
    context: EvalContext,
  ): [boolean, string] {
    const field = condition.field ?? null;
    const fieldValue = resolveField(field, context);
    const target = condition.value;
    const result = evaluatePredicate(op, fieldValue, target, context);
    const explanation = this.buildLeafExplanation(op, field, fieldValue, target, context);
    return [result, explanation];
  }

  private buildLeafExplanation(
    op: string,
    field: string | null,
    fieldValue: unknown,
    target: unknown,
    context: EvalContext,
  ): string {
    const fieldName = field ?? this.defaultFieldName(op);
    if (op === "IS_NULL" || op === "IS_NOT_NULL") {
      return `${fieldName} (${formatFieldValue(field, fieldValue, context)}) ${operatorSymbol(op)}`;
    }
    if (op === "SYNC_FAILED") {
      return `${fieldName} (${formatFieldValue(field, fieldValue, context)}) = failed`;
    }
    return (
      `${fieldName} (${formatFieldValue(field, fieldValue, context)}) ` +
      `${operatorSymbol(op)} ${formatTargetValue(field, target, context)}`
    );
  }

  private defaultFieldName(op: string): string {
    if (op === "SYNC_FAILED") return "sync_run.status";
    if (op === "CONSENT_EXPIRING_WITHIN_DAYS") return "provider_connection.consent_expires_at";
    return "value";
  }

  private requireArgs(condition: ConditionNode): ConditionNode[] {
    const args = condition.args;
    if (!Array.isArray(args) || args.length === 0) {
      throw new Error("Logical operator requires non-empty args list");
    }
    return args;
  }

  private wrap(explanation: string): string {
    if (explanation.includes(" AND ") || explanation.includes(" OR ")) {
      return `(${explanation})`;
    }
    return explanation;
  }
}
