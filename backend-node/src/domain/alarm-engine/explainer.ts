import { formatFieldValue, formatTargetValue, operatorSymbol, resolveField } from "./predicates.js";
import type { ConditionNode, EvalContext } from "./types.js";

/**
 * Node port of `manifold.alarm_engine.explainer.AlarmExplainer` (Python). Deliberately duplicates
 * most of `AlarmEvaluator`'s explanation-building logic -- that duplication already exists in the
 * Python source (the two classes are independently maintained there), so this port preserves the
 * same shape rather than "fixing" it by sharing one explanation builder; a divergence between the
 * two Python classes down the line would otherwise get invisibly collapsed by a Node-side refactor.
 */
export class AlarmExplainer {
  explain(condition: ConditionNode, context: EvalContext, _result: boolean): string {
    return this.explainNode(condition, context);
  }

  private explainNode(condition: ConditionNode, context: EvalContext): string {
    const op = String(condition.op ?? "").toUpperCase();
    if (op === "AND") {
      return (condition.args ?? [])
        .map((arg) => this.wrap(this.explainNode(arg, context)))
        .join(" AND ");
    }
    if (op === "OR") {
      return (condition.args ?? [])
        .map((arg) => this.wrap(this.explainNode(arg, context)))
        .join(" OR ");
    }
    if (op === "NOT") {
      const inner = (condition.args ?? [])[0];
      return `NOT ${this.wrap(this.explainNode(inner as ConditionNode, context))}`;
    }
    return this.explainLeaf(op, condition, context);
  }

  private explainLeaf(op: string, condition: ConditionNode, context: EvalContext): string {
    const field = condition.field ?? null;
    const fieldName = field ?? this.defaultFieldName(op);
    const actual = resolveField(field, context);
    const expected = condition.value;
    if (op === "IS_NULL" || op === "IS_NOT_NULL") {
      return `${fieldName} (${formatFieldValue(field, actual, context)}) ${operatorSymbol(op)}`;
    }
    if (op === "SYNC_FAILED") {
      return `${fieldName} (${formatFieldValue(field, actual, context)}) = failed`;
    }
    return (
      `${fieldName} (${formatFieldValue(field, actual, context)}) ` +
      `${operatorSymbol(op)} ${formatTargetValue(field, expected, context)}`
    );
  }

  private defaultFieldName(op: string): string {
    if (op === "SYNC_FAILED") return "sync_run.status";
    if (op === "CONSENT_EXPIRING_WITHIN_DAYS") return "provider_connection.consent_expires_at";
    return "value";
  }

  private wrap(explanation: string): string {
    if (explanation.includes(" AND ") || explanation.includes(" OR ")) {
      return `(${explanation})`;
    }
    return explanation;
  }
}
