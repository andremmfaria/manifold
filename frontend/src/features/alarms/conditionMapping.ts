/**
 * Two-way mapping between react-querybuilder's AST (used by AlarmRuleBuilder) and the alarm
 * engine's condition-tree schema (backend/src/manifold/alarm_engine/{evaluator,predicates}.py).
 * Plan §8 Phase 4 (C-5, slice-3 F7).
 *
 * Ground truth verified directly against the Python source (not the plan's own shorthand,
 * which sketches leaves as `{op, field, args}` — the real evaluator reads a *scalar* `value`
 * key on leaves, only using `args` for the AND/OR/NOT logical composition):
 *   - evaluator.py `_evaluate_leaf`: `target = condition.get("value")` (singular, not an array).
 *   - evaluator.py `_evaluate_and/_or/_not`: `args = condition.get("args")` (list of sub-nodes).
 *   - predicates.py `_OPERATOR_SYMBOLS`/`_PREDICATES`: the exact enum operator names.
 *   - domain/alarm_evaluator.py `_build_context`: the only real dotted paths the engine
 *     resolves are `account.balance`, `account.currency`, `sync_run.status`,
 *     `sync_run.error_code`, `provider_connection.auth_status`,
 *     `provider_connection.consent_expires_at`.
 * This module's leaf shape therefore follows the verified evaluator, not the plan's shorthand.
 */
import type { RuleGroupType, RuleType } from 'react-querybuilder'

// ─── Engine condition tree (evaluator.py's own shape) ──────────────────────────

export type EngineOperator =
  | 'EQ'
  | 'NEQ'
  | 'GT'
  | 'GTE'
  | 'LT'
  | 'LTE'
  | 'CONTAINS'
  | 'STARTS_WITH'
  | 'MATCHES'
  | 'IN_LIST'
  | 'IS_NULL'
  | 'IS_NOT_NULL'
  | 'SYNC_FAILED'
  | 'CONSENT_EXPIRING_WITHIN_DAYS'

export interface EngineLeaf {
  op: EngineOperator
  field?: string
  value?: unknown
}

export interface EngineGroup {
  op: 'AND' | 'OR' | 'NOT'
  args: EngineCondition[]
}

export type EngineCondition = EngineGroup | EngineLeaf

function isEngineGroup(c: EngineCondition): c is EngineGroup {
  return c.op === 'AND' || c.op === 'OR' || c.op === 'NOT'
}

// ─── Builder field <-> engine dotted-path map ───────────────────────────────────
// Only fields the real engine context actually resolves (see module doc) are round-trippable
// through the dotted path. `sync_failed`/`consent_expires_within_days` are pseudo-fields whose
// operator alone selects the engine op — the builder never asks for a comparison operator on
// them (SYNC_FAILED and CONSENT_EXPIRING_WITHIN_DAYS aren't ordinary field comparisons).

const FIELD_TO_CONTEXT_PATH: Record<string, string> = {
  balance: 'account.balance',
  currency: 'account.currency',
  transaction_amount: 'transaction.amount',
  transaction_type: 'transaction.type',
}

const CONTEXT_PATH_TO_FIELD: Record<string, string> = Object.fromEntries(
  Object.entries(FIELD_TO_CONTEXT_PATH).map(([field, path]) => [path, field]),
)

export const SYNC_FAILED_FIELD = 'connection_sync_failed'
export const SYNC_FAILED_CONTEXT_PATH = 'sync_run.status'
export const SYNC_FAILED_OPERATOR = 'isFailed'

export const CONSENT_EXPIRING_FIELD = 'consent_expires_within_days'
export const CONSENT_EXPIRING_CONTEXT_PATH = 'provider_connection.consent_expires_at'
export const CONSENT_EXPIRING_OPERATOR = 'expiresWithinDays'

// ─── Operator symbol (react-querybuilder) <-> engine enum ───────────────────────

const OPERATOR_SYMBOL_TO_ENGINE: Record<string, EngineOperator> = {
  '=': 'EQ',
  '!=': 'NEQ',
  '<': 'LT',
  '<=': 'LTE',
  '>': 'GT',
  '>=': 'GTE',
  contains: 'CONTAINS',
  beginsWith: 'STARTS_WITH',
  in: 'IN_LIST',
  null: 'IS_NULL',
  notNull: 'IS_NOT_NULL',
}

const ENGINE_TO_OPERATOR_SYMBOL: Record<string, string> = Object.fromEntries(
  Object.entries(OPERATOR_SYMBOL_TO_ENGINE).map(([symbol, op]) => [op, symbol]),
)

// ─── Builder AST -> Engine condition ────────────────────────────────────────────

export function builderToEngineCondition(group: RuleGroupType): EngineCondition {
  const args = group.rules.map((r) =>
    isRuleGroup(r) ? builderToEngineCondition(r) : ruleToEngineLeaf(r),
  )
  const inner: EngineCondition =
    args.length === 1 ? args[0] : { op: group.combinator === 'or' ? 'OR' : 'AND', args }
  return group.not ? { op: 'NOT', args: [inner] } : inner
}

function isRuleGroup(r: RuleType | RuleGroupType): r is RuleGroupType {
  return 'rules' in r
}

function ruleToEngineLeaf(rule: RuleType): EngineLeaf {
  if (rule.field === SYNC_FAILED_FIELD) {
    return { op: 'SYNC_FAILED', field: SYNC_FAILED_CONTEXT_PATH }
  }
  if (rule.field === CONSENT_EXPIRING_FIELD) {
    return {
      op: 'CONSENT_EXPIRING_WITHIN_DAYS',
      field: CONSENT_EXPIRING_CONTEXT_PATH,
      value: rule.value,
    }
  }
  const op = OPERATOR_SYMBOL_TO_ENGINE[rule.operator] ?? 'EQ'
  const field = FIELD_TO_CONTEXT_PATH[rule.field] ?? rule.field
  if (op === 'IS_NULL' || op === 'IS_NOT_NULL') {
    return { op, field }
  }
  return { op, field, value: rule.value }
}

// ─── Engine condition -> Builder AST ────────────────────────────────────────────

let idCounter = 0
function nextId(): string {
  idCounter += 1
  return `r${idCounter}`
}

export function engineConditionToBuilder(condition: EngineCondition): RuleGroupType {
  if (isEngineGroup(condition)) {
    if (condition.op === 'NOT') {
      // A single-argument NOT wraps one inner node — represent as a `not`-flagged group
      // containing that inner node's own children (re-derived group) so `not` stays a group
      // property, matching react-querybuilder's own `RuleGroupType.not` flag.
      const inner = condition.args[0]
      const innerGroup = isEngineGroup(inner) ? engineConditionToBuilder(inner) : null
      if (innerGroup) {
        return { ...innerGroup, not: true, id: nextId() }
      }
      return {
        id: nextId(),
        combinator: 'and',
        not: true,
        rules: [engineLeafToRule(inner as EngineLeaf)],
      }
    }
    return {
      id: nextId(),
      combinator: condition.op === 'OR' ? 'or' : 'and',
      rules: condition.args.map((c) =>
        isEngineGroup(c) ? engineConditionToBuilder(c) : engineLeafToRule(c),
      ),
    }
  }
  // A bare leaf at the top (no logical wrapper) — wrap in a single-rule AND group so the
  // builder always has a RuleGroupType to render.
  return { id: nextId(), combinator: 'and', rules: [engineLeafToRule(condition)] }
}

function engineLeafToRule(leaf: EngineLeaf): RuleType {
  if (leaf.op === 'SYNC_FAILED') {
    return { id: nextId(), field: SYNC_FAILED_FIELD, operator: SYNC_FAILED_OPERATOR, value: true }
  }
  if (leaf.op === 'CONSENT_EXPIRING_WITHIN_DAYS') {
    return {
      id: nextId(),
      field: CONSENT_EXPIRING_FIELD,
      operator: CONSENT_EXPIRING_OPERATOR,
      value: leaf.value,
    }
  }
  const field = (leaf.field && CONTEXT_PATH_TO_FIELD[leaf.field]) ?? leaf.field ?? 'value'
  const operator = ENGINE_TO_OPERATOR_SYMBOL[leaf.op] ?? '='
  return { id: nextId(), field, operator, value: leaf.value }
}
