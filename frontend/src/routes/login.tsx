import { FormEvent, useEffect, useState } from 'react'
import { createRoute, redirect, useNavigate, useSearch } from '@tanstack/react-router'
import { startAuthentication } from '@simplewebauthn/browser'
import { rootRoute } from './__root'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { useAuth } from '@/features/auth/useAuth'
import {
  webauthnAuthenticateOptions,
  webauthnAuthenticateVerify,
} from '@/generated/two-factor/two-factor'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'

/** Guard against open-redirect: only allow same-origin paths. */
function isSafeRedirect(url: string): boolean {
  return url.startsWith('/') && !url.startsWith('//') && !url.includes(':')
}

export const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: (search: Record<string, unknown>) => ({
    redirect: typeof search.redirect === 'string' ? search.redirect : undefined,
  }),
  beforeLoad: ({
    context,
    search,
  }: {
    context: { auth: AuthContextValue }
    search: { redirect?: string }
  }) => {
    if (context.auth.isAuthenticated) {
      // Forward the redirect param so a mid-session link-open still lands correctly.
      const to = search.redirect && isSafeRedirect(search.redirect) ? search.redirect : '/'
      throw redirect({ to })
    }
  },
  component: LoginPage,
})

function LoginPage() {
  const auth = useAuth()
  const navigate = useNavigate()
  const { redirect: redirectTo } = useSearch({ from: loginRoute.id })
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)

  // Redirect once auth state has propagated to the router context (avoids navigating with a
  // stale context that would bounce straight back to /login).
  useEffect(() => {
    if (!auth.isAuthenticated) return
    if (auth.mustChangePassword) {
      void navigate({ to: '/change-password' })
      return
    }
    // Restore original URL if it is a safe internal path, otherwise fall back to root.
    const destination = redirectTo && isSafeRedirect(redirectTo) ? redirectTo : '/'
    void navigate({ to: destination })
  }, [auth.isAuthenticated, auth.mustChangePassword, navigate, redirectTo])

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    try {
      setError(null)
      await auth.login({ username, password })
    } catch {
      setError('Login failed')
    }
  }

  // Phase I.4: `auth.login()` resolved to `MfaChallengeResponse` (still no session) -- collect
  // the 2nd factor before this route's own redirect effect ever sees `isAuthenticated: true`.
  if (auth.mfaChallenge) {
    return <MfaChallengeStep methods={auth.mfaChallenge.methods} />
  }

  return (
    <div className="flex min-h-screen">
      {/* ── Left: form panel ── */}
      <main className="flex flex-1 flex-col items-center justify-center bg-background px-6 py-12 lg:max-w-[45%]">
        <div className="w-full max-w-[360px]">
          {/* Logo + wordmark */}
          <div className="mb-8 flex items-center gap-2.5">
            <img src="/logo.svg" alt="Manifold logo" className="h-8 w-8" />
            <span className="text-lg font-semibold tracking-tight text-foreground">Manifold</span>
          </div>

          {/* Heading */}
          <div className="mb-6">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">Sign in</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Welcome back. Enter your credentials to continue.
            </p>
          </div>

          {/* Form */}
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="username">Email or username</Label>
              <Input
                id="username"
                placeholder="Email or username"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <Button type="submit" size="lg" className="mt-1 w-full">
              Sign in
            </Button>
          </form>
        </div>
      </main>

      {/* ── Right: brand panel (desktop only) ── */}
      <aside
        aria-hidden="true"
        className="hidden lg:flex lg:flex-1 lg:flex-col lg:items-center lg:justify-center lg:relative lg:overflow-hidden"
        style={{
          background:
            'linear-gradient(135deg, oklch(0.18 0.04 186) 0%, oklch(0.22 0.06 186) 40%, oklch(0.28 0.09 190) 100%)',
        }}
      >
        {/* Dot-grid overlay */}
        <div
          className="absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              'radial-gradient(circle, oklch(0.85 0.06 186) 1px, transparent 1px)',
            backgroundSize: '28px 28px',
          }}
        />

        {/* Teal radial glow */}
        <div
          className="absolute inset-0 opacity-20"
          style={{
            background:
              'radial-gradient(ellipse 70% 60% at 60% 50%, oklch(0.511 0.086 186.4) 0%, transparent 70%)',
          }}
        />

        {/* Content */}
        <div className="relative z-10 max-w-sm px-8 text-center">
          <div className="mb-6 flex justify-center">
            <img src="/logo.svg" alt="" className="h-12 w-12 opacity-90" />
          </div>
          <h2 className="text-3xl font-semibold leading-tight tracking-tight text-white">
            Sync everything.
            <br />
            Observe anything.
          </h2>
          <p className="mt-4 text-sm leading-relaxed text-white/60">
            Manifold connects your data sources, keeps them in sync, and surfaces what matters —
            alarms, trends, and observability signals in one place.
          </p>

          {/* Feature pills */}
          <ul className="mt-8 flex flex-col gap-2.5 text-left">
            {[
              'Real-time data sync across providers',
              'Smart alarms with confidence scoring',
              'Unified observability dashboard',
            ].map((feat) => (
              <li key={feat} className="flex items-center gap-2.5 text-sm text-white/70">
                <span
                  className="h-1.5 w-1.5 flex-shrink-0 rounded-full"
                  style={{ background: 'oklch(0.65 0.10 186)' }}
                />
                {feat}
              </li>
            ))}
          </ul>
        </div>
      </aside>
    </div>
  )
}

/**
 * Phase I.4 (`.plans/redesign/passkeys-2fa-design.md` §3/§4): the 2nd-factor step, rendered in
 * place of the credentials form once `auth.login()` has returned `MfaChallengeResponse`. Offers
 * whichever methods the account actually has enrolled (`methods`, from that response) --
 * TOTP/recovery-code submit through `AuthProvider`'s own `verifyTotp`/`verifyRecoveryCode` (which
 * call the contract endpoints and refresh auth state on success); the WebAuthn/passkey path runs
 * the real browser ceremony directly against the generated client (`@simplewebauthn/browser`'s
 * `startAuthentication`, the one piece that must live in a component, not `AuthProvider`, since it
 * needs the browser's `navigator.credentials` API), then calls `auth.completeMfaChallenge()` to
 * pick up the session the backend already issued.
 */
function MfaChallengeStep({ methods }: { methods: string[] }) {
  const auth = useAuth()
  const [mode, setMode] = useState<'totp' | 'recovery'>(
    methods.includes('totp') ? 'totp' : 'recovery',
  )
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [webauthnPending, setWebauthnPending] = useState(false)

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      if (mode === 'totp') await auth.verifyTotp(code)
      else await auth.verifyRecoveryCode(code)
    } catch {
      setError(mode === 'totp' ? 'Invalid or expired code.' : 'Invalid or already-used recovery code.')
    } finally {
      setSubmitting(false)
    }
  }

  async function onUsePasskey() {
    setError(null)
    setWebauthnPending(true)
    try {
      const optionsRes = await webauthnAuthenticateOptions({})
      if (optionsRes.status !== 200) {
        throw new Error('failed to start passkey ceremony')
      }
      const credential = await startAuthentication({
        // Opaque per the contract (`unknown`) -- the browser-generated options object passes
        // through untouched between the server and `@simplewebauthn/browser`.
        optionsJSON: optionsRes.data.public_key as Parameters<
          typeof startAuthentication
        >[0]['optionsJSON'],
      })
      const verifyRes = await webauthnAuthenticateVerify({
        challenge_id: optionsRes.data.challenge_id,
        credential,
      })
      if (verifyRes.status !== 200) {
        throw new Error('passkey verification failed')
      }
      await auth.completeMfaChallenge()
    } catch {
      setError('Passkey verification failed or was cancelled.')
    } finally {
      setWebauthnPending(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-6 py-12">
      <div className="w-full max-w-[360px]">
        <div className="mb-8 flex items-center gap-2.5">
          <img src="/logo.svg" alt="Manifold logo" className="h-8 w-8" />
          <span className="text-lg font-semibold tracking-tight text-foreground">Manifold</span>
        </div>
        <div className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Two-factor verification
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {mode === 'totp'
              ? 'Enter the 6-digit code from your authenticator app.'
              : 'Enter one of your recovery codes.'}
          </p>
        </div>
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mfa-code">{mode === 'totp' ? 'Authentication code' : 'Recovery code'}</Label>
            <Input
              id="mfa-code"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={mode === 'totp' ? '123456' : 'xxxx-xxxx-xxxx-xxxx'}
            />
          </div>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <Button type="submit" size="lg" className="mt-1 w-full" disabled={submitting || code.length === 0}>
            {submitting ? 'Verifying…' : 'Verify'}
          </Button>
        </form>
        <div className="mt-4 flex flex-col gap-2 text-sm">
          <button
            type="button"
            className="text-left text-muted-foreground underline-offset-2 hover:underline"
            onClick={() => {
              setMode(mode === 'totp' ? 'recovery' : 'totp')
              setCode('')
              setError(null)
            }}
          >
            {mode === 'totp' ? 'Use a recovery code instead' : 'Use an authenticator code instead'}
          </button>
          {methods.includes('webauthn') && (
            <button
              type="button"
              className="text-left text-muted-foreground underline-offset-2 hover:underline"
              onClick={() => void onUsePasskey()}
              disabled={webauthnPending}
            >
              {webauthnPending ? 'Waiting for passkey…' : 'Use a passkey instead'}
            </button>
          )}
          <button
            type="button"
            className="text-left text-muted-foreground underline-offset-2 hover:underline"
            onClick={() => auth.cancelMfaChallenge()}
          >
            Back to sign in
          </button>
        </div>
      </div>
    </div>
  )
}
