import { cn } from '@/lib/utils'

export type BalanceRangePreset = '7d' | '30d' | '90d' | '1y'

export const BALANCE_RANGE_OPTIONS: { value: BalanceRangePreset; label: string }[] = [
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
  { value: '90d', label: '90d' },
  { value: '1y', label: '1y' },
]

/** Preset -> whole days back from "now", used to derive the `from` query param. */
const PRESET_DAYS: Record<BalanceRangePreset, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
  '1y': 365,
}

/** Resolves a preset to a `{ from, to }` ISO timestamp pair for the balances query. */
export function resolveBalanceRange(preset: BalanceRangePreset): { from: string; to: string } {
  const to = new Date()
  const from = new Date(to.getTime() - PRESET_DAYS[preset] * 86_400_000)
  return { from: from.toISOString(), to: to.toISOString() }
}

export const BALANCE_RANGE_LABELS: Record<BalanceRangePreset, string> = {
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  '1y': 'Last 1 year',
}

/**
 * Segmented range control for the balance-history chart (comp pattern: a small
 * pill-group of relative-time presets). Mirrors TopBar's ThemeToggle segmented
 * control for visual consistency across the app.
 */
export function BalanceRangeSelector({
  value,
  onChange,
}: {
  value: BalanceRangePreset
  onChange: (preset: BalanceRangePreset) => void
}) {
  return (
    <div
      role="group"
      aria-label="Balance history range"
      className="flex items-center gap-0.5 rounded-lg bg-secondary p-0.5"
    >
      {BALANCE_RANGE_OPTIONS.map(({ value: preset, label }) => {
        const active = value === preset
        return (
          <button
            key={preset}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(preset)}
            className={cn(
              'h-7 min-w-9 rounded-md px-2 text-xs font-medium transition-colors',
              active
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {label}
          </button>
        )
      })}
    </div>
  )
}
