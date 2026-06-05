/**
 * SessionTimeoutManager pure-logic tests.
 *
 * Follows the project pattern (email.test.tsx / AlarmRuleBuilder.test.tsx) of
 * extracting the logic under test as pure functions and running without a DOM /
 * render harness (vitest environment: node).
 *
 * Behaviours validated:
 *   - formatCountdown formats seconds as MM:SS or Ns
 *   - Warning threshold: remaining <= 60s → modal should open
 *   - Expiry: remaining <= 0 → logout should be triggered
 *   - Heartbeat suppression: modal open → no heartbeat
 *   - Heartbeat throttle: calls within HEARTBEAT_THROTTLE_MS are skipped
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// ─── Inline the pure utilities (mirrors SessionTimeoutManager.tsx exactly) ───

const WARN_THRESHOLD_SECONDS = 60
const HEARTBEAT_THROTTLE_MS = 30_000

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return `${s}s`
  const mm = String(Math.floor(s / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

/**
 * Simulates the logic run each tick: given `remaining` seconds and whether the
 * modal is currently open, returns what action should be taken.
 */
function tickDecision(
  remaining: number,
  modalOpen: boolean,
): 'logout' | 'open-modal' | 'none' {
  if (remaining <= 0) return 'logout'
  if (remaining <= WARN_THRESHOLD_SECONDS && !modalOpen) return 'open-modal'
  return 'none'
}

/**
 * Returns whether a heartbeat should be sent given modal state and elapsed time
 * since the last heartbeat.
 */
function shouldSendHeartbeat(modalOpen: boolean, msSinceLast: number): boolean {
  if (modalOpen) return false
  return msSinceLast >= HEARTBEAT_THROTTLE_MS
}

// ─── formatCountdown ─────────────────────────────────────────────────────────

describe('formatCountdown', () => {
  it('formats 0 seconds as "0s"', () => {
    expect(formatCountdown(0)).toBe('0s')
  })

  it('formats negative seconds as "0s" (clamps to 0)', () => {
    expect(formatCountdown(-5)).toBe('0s')
  })

  it('formats 59 seconds as "59s"', () => {
    expect(formatCountdown(59)).toBe('59s')
  })

  it('formats 60 seconds as "01:00"', () => {
    expect(formatCountdown(60)).toBe('01:00')
  })

  it('formats 90 seconds as "01:30"', () => {
    expect(formatCountdown(90)).toBe('01:30')
  })

  it('formats 3600 seconds as "60:00"', () => {
    expect(formatCountdown(3600)).toBe('60:00')
  })

  it('floors fractional seconds', () => {
    expect(formatCountdown(59.9)).toBe('59s')
  })
})

// ─── tickDecision ─────────────────────────────────────────────────────────────

describe('tickDecision', () => {
  it('returns "logout" when remaining <= 0', () => {
    expect(tickDecision(0, false)).toBe('logout')
    expect(tickDecision(-1, false)).toBe('logout')
  })

  it('returns "logout" even if modal is open and remaining <= 0', () => {
    expect(tickDecision(0, true)).toBe('logout')
  })

  it('returns "open-modal" when remaining <= 60 and modal is not open', () => {
    expect(tickDecision(60, false)).toBe('open-modal')
    expect(tickDecision(1, false)).toBe('open-modal')
  })

  it('returns "none" when remaining <= 60 but modal is already open', () => {
    expect(tickDecision(30, true)).toBe('none')
  })

  it('returns "none" when remaining > 60', () => {
    expect(tickDecision(61, false)).toBe('none')
    expect(tickDecision(120, false)).toBe('none')
  })
})

// ─── shouldSendHeartbeat ──────────────────────────────────────────────────────

describe('shouldSendHeartbeat', () => {
  it('returns false when modal is open regardless of elapsed time', () => {
    expect(shouldSendHeartbeat(true, HEARTBEAT_THROTTLE_MS)).toBe(false)
    expect(shouldSendHeartbeat(true, HEARTBEAT_THROTTLE_MS + 1000)).toBe(false)
  })

  it('returns false when not enough time has elapsed since last heartbeat', () => {
    expect(shouldSendHeartbeat(false, HEARTBEAT_THROTTLE_MS - 1)).toBe(false)
    expect(shouldSendHeartbeat(false, 0)).toBe(false)
  })

  it('returns true when modal is closed and throttle period has passed', () => {
    expect(shouldSendHeartbeat(false, HEARTBEAT_THROTTLE_MS)).toBe(true)
    expect(shouldSendHeartbeat(false, HEARTBEAT_THROTTLE_MS + 5000)).toBe(true)
  })
})

// ─── Integration: fake-timer-driven state machine ────────────────────────────

describe('SessionTimeoutManager state machine (fake timers)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('modal opens once remaining drops to the warning threshold', () => {
    // Simulate idleExpiresAt = now + 61s.
    const expiresAt = new Date(Date.now() + 61_000).toISOString()
    let modalOpen = false

    // Tick at t=1s: remaining ~60s → should open modal
    vi.advanceTimersByTime(1000)
    const remaining = (new Date(expiresAt).getTime() - Date.now()) / 1000
    const decision = tickDecision(remaining, modalOpen)
    if (decision === 'open-modal') modalOpen = true

    expect(modalOpen).toBe(true)
  })

  it('logout is triggered when session expires', () => {
    const logoutCalled = { value: false }
    const expiresAt = new Date(Date.now() + 1_000).toISOString()
    const modalOpen = false

    // Tick past expiry
    vi.advanceTimersByTime(2000)
    const remaining = (new Date(expiresAt).getTime() - Date.now()) / 1000
    const decision = tickDecision(remaining, modalOpen)
    if (decision === 'logout') logoutCalled.value = true

    expect(logoutCalled.value).toBe(true)
  })
})
