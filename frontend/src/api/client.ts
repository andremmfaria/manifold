/**
 * @deprecated Phase G task 2 (plan §8 Phase G): the axios client + hand-written `src/api/*.ts`
 * modules built on it are superseded by the orval-generated fetch hooks under `src/generated/`
 * (mutator: `src/lib/api-fetch.ts`). Kept, not deleted, per the plan's rollback-safety note —
 * remove only after Phase H cutover is verified. Do not add new consumers.
 */
import axios from 'axios'
import { clearSessionHint, hasSessionHint, setSessionHint } from '@/lib/session-hint'

export { clearSessionHint, hasSessionHint, setSessionHint }

const baseURL = import.meta.env.VITE_API_BASE_URL || ''

export const client = axios.create({
  baseURL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
})

// Requests that must never themselves trigger a token refresh (avoids recursion / pointless calls).
const NO_REFRESH_PATHS = ['/api/v1/auth/refresh', '/api/v1/auth/login', '/api/v1/auth/logout']
const isNoRefreshPath = (url?: string): boolean =>
  !!url && NO_REFRESH_PATHS.some((path) => url.includes(path))

let refreshing: Promise<void> | null = null

client.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config
    const status = error.response?.status
    // Attempt a single silent refresh only when a session may exist and this isn't an auth call.
    if (
      status === 401 &&
      original &&
      !original._retry &&
      !isNoRefreshPath(original.url) &&
      hasSessionHint()
    ) {
      original._retry = true
      refreshing ??= client
        .post('/api/v1/auth/refresh')
        .then(() => undefined)
        .catch((refreshError) => {
          // Refresh failed — the session is gone; stop probing on future loads.
          clearSessionHint()
          throw refreshError
        })
        .finally(() => {
          refreshing = null
        })
      await refreshing
      return client(original)
    }
    throw error
  },
)
