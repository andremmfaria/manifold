/**
 * Persistence tests for the dashboard widget grid (plan §8 Phase 4, acceptance: "selection
 * persists via versioned localStorage['manifold:dashWidgets:v1']"). Vitest here runs under the
 * `node` environment (no jsdom global `localStorage`), so a minimal in-memory implementation is
 * installed on `globalThis` — the code under test (`loadSlots`/`saveSlots`) is exercised as-is,
 * only the underlying storage backend is swapped, matching this repo's existing convention of
 * testing real logic without a DOM render harness.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_SLOTS,
  loadSlots,
  parseStoredSlots,
  saveSlots,
  serializeSlots,
  type WidgetType,
} from '../useDashboardWidgets'

const STORAGE_KEY = 'manifold:dashWidgets:v1'

function installMemoryLocalStorage(): Map<string, string> {
  const store = new Map<string, string>()
  ;(globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => store.clear(),
    key: () => null,
    get length() {
      return store.size
    },
  } as Storage
  return store
}

describe('parseStoredSlots', () => {
  it('returns the default slots when raw is null (no stored value)', () => {
    expect(parseStoredSlots(null)).toEqual(DEFAULT_SLOTS)
  })

  it('returns the default slots for invalid JSON', () => {
    expect(parseStoredSlots('{not json')).toEqual(DEFAULT_SLOTS)
  })

  it('returns the default slots when the array is the wrong length', () => {
    expect(parseStoredSlots(JSON.stringify(['alarms', 'connection_health']))).toEqual(DEFAULT_SLOTS)
  })

  it('returns the default slots when an entry is not a known widget type', () => {
    expect(
      parseStoredSlots(
        JSON.stringify(['alarms', 'connection_health', 'spending_by_category', 'alarms']),
      ),
    ).toEqual(DEFAULT_SLOTS)
  })

  it('parses a valid, versioned 4-slot array', () => {
    const valid: WidgetType[] = [
      'balance_by_account',
      'alarms',
      'connection_health',
      'recent_transactions',
    ]
    expect(parseStoredSlots(serializeSlots(valid))).toEqual(valid)
  })
})

describe('loadSlots / saveSlots (localStorage round-trip)', () => {
  let store: Map<string, string>

  beforeEach(() => {
    store = installMemoryLocalStorage()
  })

  it('loadSlots falls back to defaults when nothing has been saved yet', () => {
    expect(loadSlots()).toEqual(DEFAULT_SLOTS)
  })

  it('saveSlots writes to the exact versioned key', () => {
    const custom: WidgetType[] = [
      'balance_by_account',
      'balance_by_account',
      'alarms',
      'connection_health',
    ]
    saveSlots(custom)
    expect(store.get(STORAGE_KEY)).toBe(JSON.stringify(custom))
  })

  it('loadSlots reflects a prior saveSlots call (persists across "reloads")', () => {
    const custom: WidgetType[] = [
      'connection_health',
      'recent_transactions',
      'upcoming_debits',
      'alarms',
    ]
    saveSlots(custom)
    // Simulate a fresh load (e.g. next page visit) reading from the same backing store.
    expect(loadSlots()).toEqual(custom)
  })

  it('loadSlots ignores a corrupted stored value and falls back to defaults', () => {
    store.set(STORAGE_KEY, 'not-json-at-all')
    expect(loadSlots()).toEqual(DEFAULT_SLOTS)
  })

  it('never resurfaces the dropped "spending by category" widget from stale storage', () => {
    // A hypothetical earlier version of the app storing a 6th/legacy widget type — the current
    // reader must reject it as invalid rather than resurrect the dropped widget (§6 Conflict 3).
    store.set(
      STORAGE_KEY,
      JSON.stringify(['spending_by_category', 'alarms', 'connection_health', 'upcoming_debits']),
    )
    expect(loadSlots()).toEqual(DEFAULT_SLOTS)
  })
})
