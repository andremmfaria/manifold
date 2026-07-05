/**
 * @deprecated Phase G task 2: superseded by `src/generated/auth/auth.ts` (used by
 * `AuthProvider.tsx`). Kept for rollback safety per the plan, not for new use.
 */
import { client } from './client'

export type LoginPayload = { username: string; password: string }
export type PasswordPayload = { current_password: string; new_password: string }

export type MeResponse = {
  id: string
  username: string
  role: string
  mustChangePassword: boolean
  first_name: string | null
  last_name: string | null
  idle_expires_at?: string
  idle_expires_in_seconds?: number
  idle_ttl_seconds?: number
}

export const authApi = {
  async login(payload: LoginPayload) {
    const response = await client.post('/api/v1/auth/login', payload)
    return response.data
  },
  async logout() {
    await client.post('/api/v1/auth/logout')
  },
  async me() {
    const response = await client.get<MeResponse>('/api/v1/auth/me')
    return response.data
  },
  async changePassword(payload: PasswordPayload) {
    await client.patch('/api/v1/auth/me/password', payload)
  },
}
