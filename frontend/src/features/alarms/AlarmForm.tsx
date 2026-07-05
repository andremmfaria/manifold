import { useState } from 'react'
import { AlarmRuleBuilder } from '@/features/alarms/AlarmRuleBuilder'
import {
  builderToEngineCondition,
  engineConditionToBuilder,
  type EngineCondition,
} from '@/features/alarms/conditionMapping'
import { useAccounts } from '@/features/accounts/useAccounts'
import { useNotifiers } from '@/features/notifiers/useNotifiers'
import type { Alarm, AlarmCreateRequest } from '@/generated/models'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'

const DEFAULT_CONDITION = {
  combinator: 'and' as const,
  rules: [{ field: 'balance', operator: '<', value: 100 }],
}

/**
 * Shared by `routes/alarms/new.tsx` (create) and `routes/alarms/edit.tsx` (Phase G task 4's
 * "wire alarm Edit-rule" fix -- previously unwired entirely). `initialAlarm` pre-fills every
 * field, including the condition builder (via `engineConditionToBuilder`, the inverse of
 * `builderToEngineCondition`).
 */
export function AlarmForm({
  initialAlarm,
  submitLabel,
  pendingLabel,
  isPending,
  onSubmit,
  onCancel,
}: {
  initialAlarm?: Alarm
  submitLabel: string
  pendingLabel: string
  isPending: boolean
  onSubmit: (payload: AlarmCreateRequest) => Promise<void>
  onCancel: () => void
}) {
  const { data: accounts } = useAccounts()
  const { data: notifiers } = useNotifiers()

  const [name, setName] = useState(initialAlarm?.name ?? '')
  const [accountIds, setAccountIds] = useState<string[]>(initialAlarm?.account_ids ?? [])
  const [notifierIds, setNotifierIds] = useState<string[]>(initialAlarm?.notifier_ids ?? [])

  const [condition, setCondition] = useState(
    initialAlarm?.condition
      ? engineConditionToBuilder(initialAlarm.condition as unknown as EngineCondition)
      : DEFAULT_CONDITION,
  )

  const [repeatCount, setRepeatCount] = useState(initialAlarm?.repeat_count ?? 1)
  const [forDurationMinutes, setForDurationMinutes] = useState(
    initialAlarm?.for_duration_minutes ?? 0,
  )
  const [cooldownMinutes, setCooldownMinutes] = useState(initialAlarm?.cooldown_minutes ?? 60)
  const [notifyOnResolve, setNotifyOnResolve] = useState(initialAlarm?.notify_on_resolve ?? false)
  const [error, setError] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')

    try {
      if (!name) throw new Error('Name is required')
      if (accountIds.length === 0) throw new Error('At least one account is required')

      await onSubmit({
        name,
        // The builder produces react-querybuilder's AST; the backend's alarm engine expects
        // its own condition-tree schema (C-5, plan §8 Phase 4) — convert at the boundary
        // rather than sending the builder's shape straight through.
        condition: builderToEngineCondition(
          condition as any,
        ) as unknown as AlarmCreateRequest['condition'],
        account_ids: accountIds,
        notifier_ids: notifierIds,
        repeat_count: repeatCount,
        for_duration_minutes: forDurationMinutes,
        cooldown_minutes: cooldownMinutes,
        notify_on_resolve: notifyOnResolve,
      })
    } catch (err: any) {
      setError(err.message || 'Failed to save alarm')
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Alarm Details</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-6">
          {error && (
            <div className="p-3 bg-destructive/10 text-destructive text-sm rounded-lg border border-destructive/20">
              {error}
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="alarm-name">Alarm Name</Label>
            <Input
              id="alarm-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Low Balance Alert"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="alarm-accounts">Accounts to Monitor</Label>
            <select
              id="alarm-accounts"
              multiple
              value={accountIds}
              onChange={(e) =>
                setAccountIds(Array.from(e.target.selectedOptions, (option) => option.value))
              }
              className="h-32 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm text-foreground focus-visible:outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {accounts?.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.display_name || acc.account_type}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">Hold Ctrl/Cmd to select multiple</p>
          </div>

          <div className="space-y-2">
            <Label>Trigger Condition</Label>
            <AlarmRuleBuilder value={condition} onChange={setCondition} />
          </div>

          <div className="space-y-2">
            <Label htmlFor="alarm-notifiers">Notifiers (Optional)</Label>
            <select
              id="alarm-notifiers"
              multiple
              value={notifierIds}
              onChange={(e) =>
                setNotifierIds(Array.from(e.target.selectedOptions, (option) => option.value))
              }
              className="h-32 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm text-foreground focus-visible:outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {notifiers?.items.map((notifier) => (
                <option key={notifier.id} value={notifier.id}>
                  {notifier.name} ({notifier.type})
                </option>
              ))}
            </select>
          </div>

          <Separator />

          <div>
            <h3 className="text-sm font-semibold mb-4 text-foreground">Advanced Settings</h3>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="repeat-count">Required consecutive matches</Label>
                <Input
                  id="repeat-count"
                  type="number"
                  min="1"
                  value={repeatCount}
                  onChange={(e) => setRepeatCount(parseInt(e.target.value))}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="for-duration">For duration (minutes)</Label>
                <Input
                  id="for-duration"
                  type="number"
                  min="0"
                  value={forDurationMinutes}
                  onChange={(e) => setForDurationMinutes(parseInt(e.target.value))}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="cooldown">Cooldown (minutes)</Label>
                <Input
                  id="cooldown"
                  type="number"
                  min="0"
                  value={cooldownMinutes}
                  onChange={(e) => setCooldownMinutes(parseInt(e.target.value))}
                />
              </div>

              <div className="flex items-center gap-2 pt-6">
                <input
                  type="checkbox"
                  id="notify_on_resolve"
                  checked={notifyOnResolve}
                  onChange={(e) => setNotifyOnResolve(e.target.checked)}
                  className="h-4 w-4 rounded border-input accent-primary"
                />
                <Label htmlFor="notify_on_resolve">Notify when resolved</Label>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? pendingLabel : submitLabel}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}
