import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { Account, SuggestionItem } from '@/generated/models'
import { mergeIdentities, dismissSuggestion } from '@/generated/identities/identities'
import { getGetIdentitySuggestionsQueryKey } from '@/generated/identities/identities'
import { getListAccountsQueryKey } from '@/generated/accounts/accounts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Label } from '@/components/ui/label'

// Comp's "Review possible duplicates" batch modal (slice-3 F5, plan §8 Phase 4). Integrates
// with the existing MergeSuggestionsBar (the bar's "Review all" button opens this) and applies
// each row's decision via the EXISTING per-pair merge/dismiss identity endpoints — no new
// backend surface. The per-pair "Merge into X, archive Y" choice in the comp assumes the
// caller picks which side survives; the real merge endpoint takes only `account_ids` and always
// keeps the oldest account as primary (see MergeConfirmDialog's copy) — so this offers exactly
// one merge option per pair (labeled with both account names) rather than two directions that
// the API can't actually honor.

type Decision = 'keep' | 'merge'

function pairKey(s: SuggestionItem): string {
  return `${s.account_a_id}:${s.account_b_id}`
}

function accountLabel(accounts: Account[], id: string): string {
  const a = accounts.find((x) => x.id === id)
  return a?.display_name || a?.account_type.replace(/_/g, ' ') || id.slice(0, 8) + '…'
}

export function MergeReviewModal({
  open,
  onOpenChange,
  suggestions,
  accounts,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  suggestions: SuggestionItem[]
  accounts: Account[]
}) {
  const queryClient = useQueryClient()
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const [isApplying, setIsApplying] = useState(false)

  const total = suggestions.length
  const decidedCount = useMemo(
    () => suggestions.filter((s) => decisions[pairKey(s)] !== undefined).length,
    [suggestions, decisions],
  )
  const allDecided = total > 0 && decidedCount === total

  function reset() {
    setDecisions({})
  }

  function handleOpenChange(next: boolean) {
    if (!next) reset()
    onOpenChange(next)
  }

  async function applyDecisions() {
    setIsApplying(true)
    const results = await Promise.allSettled(
      suggestions.map(async (s) => {
        const decision = decisions[pairKey(s)]
        const result =
          decision === 'merge'
            ? await mergeIdentities({ account_ids: [s.account_a_id, s.account_b_id] })
            : // 'keep' (or, defensively, undecided) — dismiss so it stops resurfacing.
              await dismissSuggestion({
                account_a_id: s.account_a_id,
                account_b_id: s.account_b_id,
                write_do_not_merge: decision === 'keep',
              })
        if (result.status !== 200) throw new Error('decision failed')
        return result.data
      }),
    )
    setIsApplying(false)

    const failed = results.filter((r) => r.status === 'rejected').length
    const succeeded = results.length - failed
    if (failed === 0) {
      toast.success(`Applied ${succeeded} decision${succeeded !== 1 ? 's' : ''}`)
    } else {
      toast.warning(`Applied ${succeeded} of ${results.length} decisions (${failed} failed)`)
    }

    queryClient.invalidateQueries({ queryKey: getListAccountsQueryKey() })
    queryClient.invalidateQueries({ queryKey: getGetIdentitySuggestionsQueryKey() })
    handleOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Review possible duplicates</DialogTitle>
          <DialogDescription>
            Decide each pair below, then apply all decisions at once.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-96 space-y-3 overflow-y-auto pr-1">
          {suggestions.map((s) => {
            const key = pairKey(s)
            const labelA = accountLabel(accounts, s.account_a_id)
            const labelB = accountLabel(accounts, s.account_b_id)
            return (
              <div key={key} className="rounded-lg border border-border p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium truncate">
                    {labelA} <span className="text-muted-foreground">&amp;</span> {labelB}
                  </span>
                  <Badge variant="outline" className="shrink-0 font-mono text-xs">
                    {Math.round(s.score * 100)}% match
                  </Badge>
                </div>
                <RadioGroup
                  value={decisions[key] ?? ''}
                  onValueChange={(v) => setDecisions((prev) => ({ ...prev, [key]: v as Decision }))}
                  className="gap-2"
                >
                  <div className="flex items-center gap-2">
                    <RadioGroupItem value="keep" id={`${key}-keep`} />
                    <Label htmlFor={`${key}-keep`} className="font-normal cursor-pointer">
                      Keep both
                    </Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <RadioGroupItem value="merge" id={`${key}-merge`} />
                    <Label htmlFor={`${key}-merge`} className="font-normal cursor-pointer">
                      Merge into {labelA}, archive {labelB}
                    </Label>
                  </div>
                </RadioGroup>
              </div>
            )
          })}
        </div>

        <DialogFooter className="flex-row items-center justify-between sm:justify-between">
          <span className="text-sm text-muted-foreground">
            {decidedCount} of {total} decided
          </span>
          <Button onClick={applyDecisions} disabled={!allDecided || isApplying}>
            {isApplying ? 'Applying…' : 'Apply decisions'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
