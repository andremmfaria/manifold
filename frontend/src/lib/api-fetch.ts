import { clearSessionHint, hasSessionHint } from './session-hint'
import { notifyMustChangePasswordDetected } from './must-change-password-bus'

/**
 * Custom fetch mutator for orval's `httpClient: 'fetch'` mode (see orval.config.ts). Deliberately
 * does not throw on non-2xx responses: the generated response types are a discriminated union
 * keyed on `status` (e.g. `getUserResponse = getUserResponseSuccess | getUserResponseError`), so
 * callers narrow on `.status` rather than catching. A rejected promise here is reserved for
 * genuine network failures, which react-query surfaces via its own `error` field.
 *
 * `credentials: 'include'` is mandatory on every request (Phase G task 2 acceptance): the
 * httponly session cookie set by Phase F2 auth flows must be sent for cookie-gated endpoints to
 * work, and must be sendable cross-origin once the frontend and backend-node are no longer
 * necessarily same-origin post-cutover (Phase H). It is applied last (after `...options`) so a
 * caller can never accidentally weaken it.
 *
 * Ports the two cross-cutting behaviors the old axios client (`src/api/client.ts`) implemented
 * via a response interceptor, now that fetch-mode generated hooks never throw for us to intercept:
 *  - silent-refresh-then-retry-once on a 401 (unchanged semantics from the axios version).
 *  - notify-on-must-change-password on a mid-session 403 (Phase G task 4 fix — the old
 *    interceptor was 401-only). See `must-change-password-bus.ts` for why this is a notify, not a
 *    direct redirect.
 */
const NO_REFRESH_PATHS = ['/api/v1/auth/refresh', '/api/v1/auth/login', '/api/v1/auth/logout']
const isNoRefreshPath = (url: string): boolean =>
  NO_REFRESH_PATHS.some((path) => url.includes(path))

let refreshing: Promise<boolean> | null = null

function attemptRefresh(): Promise<boolean> {
  refreshing ??= fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'include' })
    .then((response) => response.ok)
    .catch(() => false)
    .finally(() => {
      refreshing = null
    })
  return refreshing
}

function isMustChangePasswordError(data: unknown): boolean {
  if (typeof data !== 'object' || data === null || !('detail' in data)) return false
  const detail = (data as { detail?: unknown }).detail
  if (typeof detail !== 'object' || detail === null || !('error' in detail)) return false
  return (detail as { error?: unknown }).error === 'must_change_password'
}

export const apiFetch = async <T>(url: string, options?: RequestInit): Promise<T> => {
  const response = await fetch(url, { ...options, credentials: 'include' })

  if (response.status === 401 && !isNoRefreshPath(url) && hasSessionHint()) {
    const refreshed = await attemptRefresh()
    if (refreshed) {
      const retried = await fetch(url, { ...options, credentials: 'include' })
      return finalize<T>(retried)
    }
    clearSessionHint()
  }

  return finalize<T>(response)
}

async function finalize<T>(response: Response): Promise<T> {
  const data = await parseBody(response)
  if (response.status === 403 && isMustChangePasswordError(data)) {
    notifyMustChangePasswordDetected()
  }
  return { status: response.status, data, headers: response.headers } as T
}

async function parseBody(response: Response): Promise<unknown> {
  if (response.status === 204) return undefined
  const contentType = response.headers.get('content-type')
  if (contentType?.includes('application/json')) return response.json()
  return response.text()
}
