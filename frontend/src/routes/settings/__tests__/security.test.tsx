/**
 * Tests for the /settings/admin/security-policy route guard and page logic (formerly
 * /settings/security — moved into the Admin > Security policy tab, plan §8 Phase 4 item 4;
 * the old path now redirects, see routes/settings/redirects.tsx).
 *
 * Following the same pattern as email.test.tsx: guards and validation are
 * extracted as pure functions and tested without a render / DOM harness.
 */
import { describe, expect, it } from 'vitest'

// ─── Guard logic (mirrors beforeLoad in settings/security.tsx exactly) ─────

interface FakeAuth {
  isAuthenticated: boolean
  mustChangePassword?: boolean
  isSuperadmin?: boolean
}

function runGuard(auth: FakeAuth, href = '/settings/admin/security-policy') {
  if (!auth.isAuthenticated) {
    return { redirect: '/login', search: { redirect: href } }
  }
  if (auth.mustChangePassword) {
    return { redirect: '/change-password' }
  }
  if (!auth.isSuperadmin) {
    return { redirect: '/settings/personal' }
  }
  return null
}

describe('/settings/admin/security-policy route guard', () => {
  it('redirects unauthenticated user to /login with redirect search param', () => {
    const result = runGuard({ isAuthenticated: false })
    expect(result?.redirect).toBe('/login')
    expect((result as { search: { redirect: string } }).search.redirect).toBe(
      '/settings/admin/security-policy',
    )
  })

  it('redirects authenticated user with mustChangePassword to /change-password', () => {
    const result = runGuard({
      isAuthenticated: true,
      mustChangePassword: true,
      isSuperadmin: true,
    })
    expect(result?.redirect).toBe('/change-password')
  })

  it('redirects a non-superadmin to /settings/personal', () => {
    const result = runGuard({
      isAuthenticated: true,
      mustChangePassword: false,
      isSuperadmin: false,
    })
    expect(result?.redirect).toBe('/settings/personal')
  })

  it('allows a superadmin through (returns null)', () => {
    const result = runGuard({
      isAuthenticated: true,
      mustChangePassword: false,
      isSuperadmin: true,
    })
    expect(result).toBeNull()
  })
})

// ─── Validation logic (mirrors handleSave in SecuritySettingsPage exactly) ──

const MIN_MINUTES = 10
const MAX_MINUTES = 480

function validateMinutes(raw: string): string | null {
  const val = Number(raw)
  if (!Number.isInteger(val) || val < MIN_MINUTES || val > MAX_MINUTES) {
    return `Must be a whole number between ${MIN_MINUTES} and ${MAX_MINUTES} minutes`
  }
  return null
}

function minutesToSeconds(minutes: number): number {
  return minutes * 60
}

// ─── Validation tests ─────────────────────────────────────────────────────────

describe('SecuritySettingsPage validation', () => {
  it('rejects value below minimum (5 minutes)', () => {
    expect(validateMinutes('5')).not.toBeNull()
  })

  it('rejects value above maximum (999 minutes)', () => {
    expect(validateMinutes('999')).not.toBeNull()
  })

  it('rejects non-integer value', () => {
    expect(validateMinutes('15.5')).not.toBeNull()
  })

  it('rejects empty string', () => {
    expect(validateMinutes('')).not.toBeNull()
  })

  it('accepts minimum boundary (10 minutes)', () => {
    expect(validateMinutes('10')).toBeNull()
  })

  it('accepts maximum boundary (480 minutes)', () => {
    expect(validateMinutes('480')).toBeNull()
  })

  it('accepts a mid-range value (60 minutes)', () => {
    expect(validateMinutes('60')).toBeNull()
  })

  it('converts valid minutes to seconds for the API call', () => {
    expect(minutesToSeconds(60)).toBe(3600)
    expect(minutesToSeconds(30)).toBe(1800)
    expect(minutesToSeconds(10)).toBe(600)
    expect(minutesToSeconds(480)).toBe(28800)
  })
})
