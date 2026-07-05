import { QueryBuilder, RuleGroupType, type ValueEditorType } from 'react-querybuilder'
import 'react-querybuilder/dist/query-builder.css'
import {
  CONSENT_EXPIRING_FIELD,
  CONSENT_EXPIRING_OPERATOR,
  SYNC_FAILED_FIELD,
  SYNC_FAILED_OPERATOR,
} from './conditionMapping'

interface AlarmRuleBuilderProps {
  value: RuleGroupType | any
  onChange: (v: RuleGroupType | any) => void
}

export function AlarmRuleBuilder({ value, onChange }: AlarmRuleBuilderProps) {
  // Define fields that can be used in rules. `balance`/`transaction_amount`/`transaction_type`/
  // `currency` map to engine dotted paths in conditionMapping.ts. The two connection-health
  // fields below (C-5, plan §8 Phase 4) have exactly one fixed operator each — the operator
  // itself picks the engine op (SYNC_FAILED / CONSENT_EXPIRING_WITHIN_DAYS), it isn't a normal
  // comparison, so no other operator choice is offered.
  const fields = [
    { name: 'balance', label: 'Balance', inputType: 'number' },
    { name: 'transaction_amount', label: 'Transaction Amount', inputType: 'number' },
    {
      name: 'transaction_type',
      label: 'Transaction Type',
      valueEditorType: 'select' as ValueEditorType,
      values: [
        { name: 'credit', label: 'Credit' },
        { name: 'debit', label: 'Debit' },
      ],
    },
    { name: 'currency', label: 'Currency' },
    {
      name: SYNC_FAILED_FIELD,
      label: 'Connection sync',
      operators: [{ name: SYNC_FAILED_OPERATOR, label: 'has failed' }],
    },
    {
      name: CONSENT_EXPIRING_FIELD,
      label: 'Consent expiry',
      inputType: 'number',
      operators: [{ name: CONSENT_EXPIRING_OPERATOR, label: 'expires within (days)' }],
    },
  ]

  // Wrap in a tokenized container — don't fight querybuilder's internal DOM
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-4">
      <QueryBuilder
        fields={fields}
        query={value as RuleGroupType}
        onQueryChange={onChange as (q: RuleGroupType) => void}
        controlClassnames={{
          queryBuilder: 'text-sm text-foreground',
          ruleGroup: 'bg-card border border-border rounded-lg p-3 mb-3',
          header: 'flex gap-2 mb-2',
          addRule:
            'bg-muted px-2 py-1 rounded text-xs font-medium hover:bg-muted/70 text-foreground',
          addGroup:
            'bg-muted px-2 py-1 rounded text-xs font-medium hover:bg-muted/70 text-foreground',
          removeGroup:
            'bg-destructive/10 text-destructive px-2 py-1 rounded text-xs font-medium hover:bg-destructive/20',
          rule: 'flex gap-2 items-center mb-2',
          fields: 'border border-border bg-background rounded px-2 py-1 text-foreground',
          operators: 'border border-border bg-background rounded px-2 py-1 text-foreground',
          value: 'border border-border bg-background rounded px-2 py-1 text-foreground',
          removeRule:
            'bg-destructive/10 text-destructive px-2 py-1 rounded text-xs font-medium hover:bg-destructive/20 ml-auto',
        }}
      />
    </div>
  )
}
