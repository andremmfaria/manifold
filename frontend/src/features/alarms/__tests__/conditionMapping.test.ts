/**
 * Round-trip tests for the builder AST <-> engine condition-tree mapping (C-5, plan §8 Phase
 * 4). Acceptance per the plan: build -> serialize (engine shape) -> deserialize (back to
 * builder) -> rebuild (engine shape again) -> assert the two engine trees are equal. The
 * builder side regenerates rule/group `id`s on every conversion, so equality is asserted on
 * the engine JSON, not on the intermediate builder AST (whose ids are incidental).
 *
 * Full engine-evaluation acceptance (does the alarm actually fire correctly) is Phase E's
 * job, per the plan; this only proves the mapping itself is lossless and structurally correct
 * against the real evaluator.py/predicates.py shapes.
 */
import { describe, expect, it } from 'vitest'
import type { RuleGroupType } from 'react-querybuilder'
import {
  builderToEngineCondition,
  CONSENT_EXPIRING_CONTEXT_PATH,
  CONSENT_EXPIRING_FIELD,
  CONSENT_EXPIRING_OPERATOR,
  engineConditionToBuilder,
  SYNC_FAILED_CONTEXT_PATH,
  SYNC_FAILED_FIELD,
  SYNC_FAILED_OPERATOR,
  type EngineCondition,
} from '../conditionMapping'

describe('builderToEngineCondition', () => {
  it('maps a simple leaf rule to an engine leaf with the dotted context path', () => {
    const ast: RuleGroupType = {
      combinator: 'and',
      rules: [{ field: 'balance', operator: '<', value: 100 }],
    }
    expect(builderToEngineCondition(ast)).toEqual({
      op: 'LT',
      field: 'account.balance',
      value: 100,
    })
  })

  it('maps every supported operator symbol to its engine enum', () => {
    const cases: Array<[string, string]> = [
      ['=', 'EQ'],
      ['!=', 'NEQ'],
      ['<', 'LT'],
      ['<=', 'LTE'],
      ['>', 'GT'],
      ['>=', 'GTE'],
      ['contains', 'CONTAINS'],
      ['beginsWith', 'STARTS_WITH'],
      ['in', 'IN_LIST'],
    ]
    for (const [symbol, engineOp] of cases) {
      const ast: RuleGroupType = {
        combinator: 'and',
        rules: [{ field: 'currency', operator: symbol, value: 'GBP' }],
      }
      expect(builderToEngineCondition(ast)).toEqual({
        op: engineOp,
        field: 'account.currency',
        value: 'GBP',
      })
    }
  })

  it('drops the value for IS_NULL / IS_NOT_NULL leaves', () => {
    const ast: RuleGroupType = {
      combinator: 'and',
      rules: [{ field: 'currency', operator: 'null', value: '' }],
    }
    expect(builderToEngineCondition(ast)).toEqual({ op: 'IS_NULL', field: 'account.currency' })
  })

  it('maps AND/OR combinators and nested groups', () => {
    const ast: RuleGroupType = {
      combinator: 'or',
      rules: [
        { field: 'balance', operator: '<', value: 100 },
        {
          combinator: 'and',
          rules: [
            { field: 'currency', operator: '=', value: 'GBP' },
            { field: 'transaction_type', operator: '=', value: 'debit' },
          ],
        },
      ],
    }
    expect(builderToEngineCondition(ast)).toEqual({
      op: 'OR',
      args: [
        { op: 'LT', field: 'account.balance', value: 100 },
        {
          op: 'AND',
          args: [
            { op: 'EQ', field: 'account.currency', value: 'GBP' },
            { op: 'EQ', field: 'transaction.type', value: 'debit' },
          ],
        },
      ],
    })
  })

  it('maps a `not`-flagged group to a NOT wrapper', () => {
    const ast: RuleGroupType = {
      combinator: 'and',
      not: true,
      rules: [{ field: 'balance', operator: '<', value: 0 }],
    }
    expect(builderToEngineCondition(ast)).toEqual({
      op: 'NOT',
      args: [{ op: 'LT', field: 'account.balance', value: 0 }],
    })
  })

  it('maps the sync-failed pseudo-field regardless of value', () => {
    const ast: RuleGroupType = {
      combinator: 'and',
      rules: [{ field: SYNC_FAILED_FIELD, operator: SYNC_FAILED_OPERATOR, value: true }],
    }
    expect(builderToEngineCondition(ast)).toEqual({
      op: 'SYNC_FAILED',
      field: SYNC_FAILED_CONTEXT_PATH,
    })
  })

  it('maps the consent-expiring pseudo-field with its numeric value', () => {
    const ast: RuleGroupType = {
      combinator: 'and',
      rules: [{ field: CONSENT_EXPIRING_FIELD, operator: CONSENT_EXPIRING_OPERATOR, value: 7 }],
    }
    expect(builderToEngineCondition(ast)).toEqual({
      op: 'CONSENT_EXPIRING_WITHIN_DAYS',
      field: CONSENT_EXPIRING_CONTEXT_PATH,
      value: 7,
    })
  })
})

describe('round-trip: builder -> engine -> builder -> engine', () => {
  const cases: Array<{ name: string; ast: RuleGroupType }> = [
    {
      name: 'simple single leaf',
      ast: { combinator: 'and', rules: [{ field: 'balance', operator: '<', value: 100 }] },
    },
    {
      name: 'nested AND/OR groups',
      ast: {
        combinator: 'or',
        rules: [
          { field: 'balance', operator: '<', value: 100 },
          {
            combinator: 'and',
            rules: [
              { field: 'currency', operator: '=', value: 'GBP' },
              { field: 'transaction_amount', operator: '>=', value: 50 },
            ],
          },
        ],
      },
    },
    {
      name: 'NOT-wrapped group',
      ast: {
        combinator: 'and',
        not: true,
        rules: [
          { field: 'balance', operator: '>', value: 0 },
          { field: 'currency', operator: '!=', value: 'USD' },
        ],
      },
    },
    {
      name: 'connection-health fields (SYNC_FAILED + CONSENT_EXPIRING_WITHIN_DAYS)',
      ast: {
        combinator: 'or',
        rules: [
          { field: SYNC_FAILED_FIELD, operator: SYNC_FAILED_OPERATOR, value: true },
          { field: CONSENT_EXPIRING_FIELD, operator: CONSENT_EXPIRING_OPERATOR, value: 14 },
        ],
      },
    },
    {
      name: 'IS_NULL leaf',
      ast: { combinator: 'and', rules: [{ field: 'currency', operator: 'null', value: '' }] },
    },
  ]

  for (const { name, ast } of cases) {
    it(`round-trips: ${name}`, () => {
      const engine1 = builderToEngineCondition(ast)
      const rebuiltAst = engineConditionToBuilder(engine1)
      const engine2 = builderToEngineCondition(rebuiltAst)
      expect(engine2).toEqual(engine1)
    })
  }
})

describe('round-trip: engine -> builder -> engine (loading an existing alarm)', () => {
  const cases: Array<{ name: string; condition: EngineCondition }> = [
    { name: 'bare leaf', condition: { op: 'LT', field: 'account.balance', value: 100 } },
    {
      name: 'AND of two leaves',
      condition: {
        op: 'AND',
        args: [
          { op: 'LT', field: 'account.balance', value: 100 },
          { op: 'EQ', field: 'account.currency', value: 'GBP' },
        ],
      },
    },
    {
      name: 'OR containing a nested AND',
      condition: {
        op: 'OR',
        args: [
          { op: 'SYNC_FAILED', field: 'sync_run.status' },
          {
            op: 'AND',
            args: [
              { op: 'GT', field: 'account.balance', value: 0 },
              {
                op: 'CONSENT_EXPIRING_WITHIN_DAYS',
                field: 'provider_connection.consent_expires_at',
                value: 30,
              },
            ],
          },
        ],
      },
    },
    {
      name: 'NOT of a leaf',
      condition: { op: 'NOT', args: [{ op: 'IS_NULL', field: 'account.currency' }] },
    },
  ]

  for (const { name, condition } of cases) {
    it(`round-trips: ${name}`, () => {
      const ast = engineConditionToBuilder(condition)
      const engineAgain = builderToEngineCondition(ast)
      expect(engineAgain).toEqual(condition)
    })
  }
})
