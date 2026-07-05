/**
 * Smoke-test for the /settings/admin/email route guard (formerly /settings/email — moved into
 * the Admin > Email tab, plan §8 Phase 4 item 4; the old path now redirects, see
 * routes/settings/redirects.tsx).
 *
 * The guard is a pure function of (context, location) → void | redirect throw.
 * We extract the identical logic here so the test stays in-process and requires
 * no render / router harness (matching the AlarmRuleBuilder test approach).
 */
import { describe, expect, it } from 'vitest'

// ─── Inline the guard logic (mirrors beforeLoad in settings/email.tsx exactly) ─

interface FakeAuth {
  isAuthenticated: boolean
  mustChangePassword?: boolean
  role?: string
}

function runGuard(auth: FakeAuth, href = '/settings/admin/email') {
  // Mirrors the beforeLoad body verbatim.
  if (!auth.isAuthenticated) {
    return { redirect: '/login', search: { redirect: href } }
  }
  if (auth.mustChangePassword) {
    return { redirect: '/change-password' }
  }
  if (auth.role !== 'superadmin') {
    return { redirect: '/settings/personal' }
  }
  return null // allowed
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('/settings/admin/email route guard', () => {
  it('redirects unauthenticated user to /login with redirect search param', () => {
    const result = runGuard({ isAuthenticated: false })
    expect(result?.redirect).toBe('/login')
    expect((result as { search: { redirect: string } }).search.redirect).toBe(
      '/settings/admin/email',
    )
  })

  it('redirects authenticated user with mustChangePassword to /change-password', () => {
    const result = runGuard({
      isAuthenticated: true,
      mustChangePassword: true,
      role: 'superadmin',
    })
    expect(result?.redirect).toBe('/change-password')
  })

  it('redirects non-superadmin (admin role) to /settings/personal', () => {
    const result = runGuard({ isAuthenticated: true, mustChangePassword: false, role: 'admin' })
    expect(result?.redirect).toBe('/settings/personal')
  })

  it('redirects non-superadmin (user role) to /settings/personal', () => {
    const result = runGuard({ isAuthenticated: true, mustChangePassword: false, role: 'user' })
    expect(result?.redirect).toBe('/settings/personal')
  })

  it('allows a superadmin through (returns null)', () => {
    const result = runGuard({
      isAuthenticated: true,
      mustChangePassword: false,
      role: 'superadmin',
    })
    expect(result).toBeNull()
  })
})
