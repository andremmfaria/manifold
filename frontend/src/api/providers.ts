/**
 * @deprecated Phase G task 2: superseded by `src/generated/providers/providers.ts`. Kept for
 * rollback safety per the plan, not for new use.
 */
import { client } from './client'

export type Provider = {
  type: string
  provider_type: string
  display_name: string
  auth_kind: string
  supports_pending: boolean
  supports_direct_debits: boolean
  supports_cards: boolean
  supports_standing_orders: boolean
}

export const providersApi = {
  async list() {
    const response = await client.get<Provider[]>('/api/v1/providers')
    return response.data
  },
}
