import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  login as loginRequest,
  logout as logoutRequest,
  getMe,
  changePassword as changePasswordRequest,
} from '@/generated/auth/auth'
import {
  verifyTotp as verifyTotpRequest,
  verifyRecoveryCode as verifyRecoveryCodeRequest,
} from '@/generated/two-factor/two-factor'
import type { LoginRequest, ChangePasswordRequest } from '@/generated/models'
import { clearSessionHint, hasSessionHint, setSessionHint } from '@/lib/session-hint'
import { onMustChangePasswordDetected } from '@/lib/must-change-password-bus'

export type LoginPayload = LoginRequest
export type PasswordPayload = ChangePasswordRequest

/** Phase I.4 (`.plans/redesign/passkeys-2fa-design.md` §3): non-null while `login()` has
 *  returned `MfaChallengeResponse` instead of a real session -- the caller (LoginPage) must
 *  collect a 2nd factor via `verifyTotp`/`verifyRecoveryCode` (or the WebAuthn ceremony, called
 *  directly against the generated client -- see `routes/login.tsx`) before a session exists. */
export type MfaChallenge = { methods: string[] }

export type AuthContextValue = {
  isAuthenticated: boolean
  id: string | null
  isSuperadmin: boolean
  username: string | null
  firstName: string | null
  lastName: string | null
  mustChangePassword: boolean
  idleExpiresAt: string | null
  idleTtlSeconds: number | null
  mfaChallenge: MfaChallenge | null
  // Accepts the server-provided remaining seconds and anchors the deadline to the local
  // clock, so the countdown is immune to client/server clock skew.
  setIdleExpiry: (expiresInSeconds: number, ttl: number) => void
  login: (payload: LoginPayload) => Promise<void>
  verifyTotp: (code: string) => Promise<void>
  verifyRecoveryCode: (recoveryCode: string) => Promise<void>
  /** Called once a WebAuthn ceremony (run by the caller directly against the generated
   *  `webauthnAuthenticateVerify` client, since it needs the browser's `navigator.credentials`
   *  API) has already completed the session server-side -- just refreshes local auth state and
   *  clears the pending challenge. */
  completeMfaChallenge: () => Promise<void>
  cancelMfaChallenge: () => void
  logout: () => Promise<void>
  changePassword: (payload: PasswordPayload) => Promise<void>
  refreshMe: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

// Turn a server-provided "seconds remaining" into an absolute deadline on the LOCAL
// clock. The countdown then compares two local-clock values, so a wrong server clock
// can never make the session look already-expired at login.
function deadlineFromSeconds(seconds: number): string {
  return new Date(Date.now() + Math.max(0, seconds) * 1000).toISOString()
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [isAuthenticated, setIsAuthenticated] = useState(false)
  const [id, setId] = useState<string | null>(null)
  const [isSuperadmin, setIsSuperadmin] = useState(false)
  const [username, setUsername] = useState<string | null>(null)
  const [firstName, setFirstName] = useState<string | null>(null)
  const [lastName, setLastName] = useState<string | null>(null)
  const [mustChangePassword, setMustChangePassword] = useState(false)
  const [idleExpiresAt, setIdleExpiresAt] = useState<string | null>(null)
  const [idleTtlSeconds, setIdleTtlSeconds] = useState<number | null>(null)
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallenge | null>(null)
  const queryClient = useQueryClient()

  function setUnauthenticated() {
    setIsAuthenticated(false)
    setId(null)
    setIsSuperadmin(false)
    setUsername(null)
    setFirstName(null)
    setLastName(null)
    setMustChangePassword(false)
    setIdleExpiresAt(null)
    setIdleTtlSeconds(null)
  }

  async function refreshMe() {
    // No prior session → don't probe the API at all; just send the user to /login.
    if (!hasSessionHint()) {
      setUnauthenticated()
      return
    }
    const result = await getMe()
    if (result.status !== 200) {
      clearSessionHint()
      setUnauthenticated()
      return
    }
    const me = result.data
    setSessionHint()
    setIsAuthenticated(true)
    setId(me.id)
    setIsSuperadmin(me.is_superadmin)
    setUsername(me.username)
    setFirstName(me.first_name ?? null)
    setLastName(me.last_name ?? null)
    // Contract field is `must_change_password` (snake_case) — the live Python backend actually
    // serializes this camelCase (`mustChangePassword`), a pre-existing FE/BE inconsistency the
    // Node contract deliberately corrects (see generated/models/meResponse.ts's doc comment).
    // Reading the old camelCase name here would silently always read `undefined` against
    // the backend, breaking the forced-password-change gate entirely.
    setMustChangePassword(me.must_change_password)
    // Prefer the skew-immune duration; fall back to the absolute timestamp only if
    // an older backend doesn't send it.
    if (me.idle_expires_in_seconds != null)
      setIdleExpiresAt(deadlineFromSeconds(me.idle_expires_in_seconds))
    else if (me.idle_expires_at !== undefined) setIdleExpiresAt(me.idle_expires_at ?? null)
    if (me.idle_ttl_seconds !== undefined) setIdleTtlSeconds(me.idle_ttl_seconds ?? null)
  }

  useEffect(() => {
    void refreshMe()
  }, [])

  // Mid-session 403 must_change_password (e.g. an admin flips the flag while the user is
  // already in the app) — see must-change-password-bus.ts. AppRouter's router.invalidate()
  // effect (main.tsx) reacts to this state flip and redirects via the existing beforeLoad guards.
  useEffect(() => onMustChangePasswordDetected(() => setMustChangePassword(true)), [])

  const value = useMemo<AuthContextValue>(
    () => ({
      isAuthenticated,
      id,
      isSuperadmin,
      username,
      firstName,
      lastName,
      mustChangePassword,
      idleExpiresAt,
      idleTtlSeconds,
      mfaChallenge,
      setIdleExpiry: (expiresInSeconds: number, ttl: number) => {
        setIdleExpiresAt(deadlineFromSeconds(expiresInSeconds))
        setIdleTtlSeconds(ttl)
      },
      login: async (payload) => {
        // Drop any cached query data from a previous session before the new
        // user loads, so user B never sees user A's accounts/transactions/etc.
        queryClient.clear()
        const result = await loginRequest(payload)
        if (result.status !== 200) {
          throw new Error('login failed')
        }
        // Phase I.4: `login` returns `MfaChallengeResponse` (still HTTP 200) instead of a real
        // session when the account has 2FA enabled -- no session cookie was set, so this must
        // NOT call `setSessionHint()`/`refreshMe()` yet. `LoginPage` reads `mfaChallenge` and
        // renders the 2nd-factor step; a real session only exists once `verifyTotp`/
        // `verifyRecoveryCode`/`completeMfaChallenge` (WebAuthn) succeeds.
        if ('mfa_required' in result.data && result.data.mfa_required) {
          setMfaChallenge({ methods: result.data.methods })
          return
        }
        setMfaChallenge(null)
        setSessionHint()
        await refreshMe()
      },
      verifyTotp: async (code) => {
        const result = await verifyTotpRequest({ code })
        if (result.status !== 200) {
          throw new Error('2fa verification failed')
        }
        setMfaChallenge(null)
        setSessionHint()
        await refreshMe()
      },
      verifyRecoveryCode: async (recoveryCode) => {
        const result = await verifyRecoveryCodeRequest({ recovery_code: recoveryCode })
        if (result.status !== 200) {
          throw new Error('recovery code verification failed')
        }
        setMfaChallenge(null)
        setSessionHint()
        await refreshMe()
      },
      completeMfaChallenge: async () => {
        setMfaChallenge(null)
        setSessionHint()
        await refreshMe()
      },
      cancelMfaChallenge: () => setMfaChallenge(null),
      logout: async () => {
        await logoutRequest()
        clearSessionHint()
        setUnauthenticated()
        // Wipe cached query data on the way out so the next user starts clean.
        queryClient.clear()
      },
      changePassword: async (payload) => {
        const result = await changePasswordRequest(payload)
        if (result.status !== 204) {
          throw new Error('change password failed')
        }
        await refreshMe()
      },
      refreshMe,
    }),
    [
      isAuthenticated,
      id,
      mustChangePassword,
      isSuperadmin,
      username,
      firstName,
      lastName,
      idleExpiresAt,
      idleTtlSeconds,
      mfaChallenge,
      queryClient,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) throw new Error('Auth context missing')
  return context
}
