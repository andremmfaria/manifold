import { useCallback, useState } from 'react'

// 2x2 configurable Overview widget grid (plan §8 Phase 4 item "Widget grid"). 5 widget types
// ship; "Spending by category" was dropped entirely per §6 Conflict 3 (brief forbids budgeting
// vocabulary/progress bars outright) — never add it back here.
export type WidgetType =
  'recent_transactions' | 'upcoming_debits' | 'alarms' | 'balance_by_account' | 'connection_health'

export const WIDGET_TYPES: WidgetType[] = [
  'recent_transactions',
  'upcoming_debits',
  'alarms',
  'balance_by_account',
  'connection_health',
]

export const WIDGET_LABELS: Record<WidgetType, string> = {
  recent_transactions: 'Recent transactions',
  upcoming_debits: 'Upcoming debits',
  alarms: 'Alarms',
  balance_by_account: 'Balance by account',
  connection_health: 'Connection health',
}

export const DEFAULT_SLOTS: WidgetType[] = [
  'recent_transactions',
  'upcoming_debits',
  'alarms',
  'connection_health',
]

const STORAGE_KEY = 'manifold:dashWidgets:v1'
const SLOT_COUNT = 4

function isWidgetType(value: unknown): value is WidgetType {
  return typeof value === 'string' && (WIDGET_TYPES as string[]).includes(value)
}

/**
 * Parse+validate the raw localStorage value. Exported (alongside {@link serializeSlots}) so
 * the persistence behavior — including graceful fallback on missing/corrupt/wrong-shape data —
 * is unit-testable without a DOM/React render harness (this repo's vitest config runs under
 * the `node` environment, matching the existing test convention of extracting pure logic).
 */
export function parseStoredSlots(raw: string | null): WidgetType[] {
  if (!raw) return DEFAULT_SLOTS
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length !== SLOT_COUNT || !parsed.every(isWidgetType)) {
      return DEFAULT_SLOTS
    }
    return parsed
  } catch {
    return DEFAULT_SLOTS
  }
}

export function serializeSlots(slots: WidgetType[]): string {
  return JSON.stringify(slots)
}

export function loadSlots(): WidgetType[] {
  try {
    return parseStoredSlots(localStorage.getItem(STORAGE_KEY))
  } catch {
    // localStorage unavailable (SSR, privacy mode, etc.) — fall back silently.
    return DEFAULT_SLOTS
  }
}

export function saveSlots(slots: WidgetType[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, serializeSlots(slots))
  } catch {
    /* storage unavailable — ignore, matches api/client.ts's session-hint pattern */
  }
}

export function useDashboardWidgets() {
  const [slots, setSlots] = useState<WidgetType[]>(loadSlots)

  const setSlot = useCallback((index: number, type: WidgetType) => {
    setSlots((prev) => {
      if (index < 0 || index >= SLOT_COUNT) return prev
      const next = [...prev]
      next[index] = type
      saveSlots(next)
      return next
    })
  }, [])

  return { slots, setSlot }
}
