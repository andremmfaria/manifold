// The auth cookies are httpOnly (unreadable by JS), so we keep a tiny localStorage flag to know
// whether a session *might* exist. It lets a never-logged-in visitor skip the /auth/me and
// /auth/refresh probes entirely — no noisy 401s before the redirect to /login.
//
// Extracted out of `src/api/client.ts` (Phase G task 2 re-point) so both the deprecated axios
// client and the new orval fetch mutator (`src/lib/api-fetch.ts`) share one source of truth.
const SESSION_HINT_KEY = 'manifold.session'

export const hasSessionHint = (): boolean => {
  try {
    return localStorage.getItem(SESSION_HINT_KEY) === '1'
  } catch {
    return false
  }
}

export const setSessionHint = (): void => {
  try {
    localStorage.setItem(SESSION_HINT_KEY, '1')
  } catch {
    /* storage unavailable — ignore */
  }
}

export const clearSessionHint = (): void => {
  try {
    localStorage.removeItem(SESSION_HINT_KEY)
  } catch {
    /* storage unavailable — ignore */
  }
}
