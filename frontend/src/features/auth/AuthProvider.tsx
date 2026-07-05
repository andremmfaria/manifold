import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  login as loginRequest,
  logout as logoutRequest,
  getMe,
  changePassword as changePasswordRequest,
} from '@/generated/auth/auth'
import type { LoginRequest, ChangePasswordRequest } from '@/generated/models'
import { clearSessionHint, hasSessionHint, setSessionHint } from '@/lib/session-hint'
import { onMustChangePasswordDetected } from '@/lib/must-change-password-bus'

export type LoginPayload = LoginRequest
export type PasswordPayload = ChangePasswordRequest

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
  // Accepts the server-provided remaining seconds and anchors the deadline to the local
  // clock, so the countdown is immune to client/server clock skew.
  setIdleExpiry: (expiresInSeconds: number, ttl: number) => void
  login: (payload: LoginPayload) => Promise<void>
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
        setSessionHint()
        await refreshMe()
      },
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
