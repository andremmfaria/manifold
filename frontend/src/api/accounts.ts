/**
 * @deprecated Phase G task 2: superseded by `src/generated/accounts/accounts.ts`. Kept for
 * rollback safety per the plan, not for new use. Notably, this hand-written `list()` dropped
 * pagination (`total`/`page`/`page_size`), silently truncating any user with >50 accounts — fixed
 * in the generated re-point (`src/features/accounts/useAccounts.ts`).
 */
import { client } from './client'

export type Account = {
  id: string
  display_name: string | null
  account_type: string
  currency: string
  current_balance: string | null
  balance_currency: string | null
  /**
   * Populated once the backend exposes identity_id on the accounts list response.
   * Null/absent means the account is not yet linked to an identity (or the backend
   * has not yet included the field). Grouping on the accounts page is gated on this.
   */
  identity_id?: string | null
}

export type AccountListResponse = {
  items: Account[]
  total: number
  page: number
  page_size: number
}

export const accountsApi = {
  async list() {
    // The API returns a paginated wrapper { items, total, page, page_size }.
    const response = await client.get<AccountListResponse>('/api/v1/accounts')
    return response.data.items
  },
  async get(accountId: string) {
    const response = await client.get<Account>(`/api/v1/accounts/${accountId}`)
    return response.data
  },
  async balances(accountId: string, range?: { from?: string; to?: string }) {
    const response = await client.get(`/api/v1/accounts/${accountId}/balances`, {
      params: range,
    })
    return response.data
  },
  async transactions(accountId: string) {
    const response = await client.get(`/api/v1/accounts/${accountId}/transactions`)
    return response.data
  },
  async directDebits(accountId: string) {
    const response = await client.get(`/api/v1/accounts/${accountId}/direct-debits`)
    return response.data
  },
  async standingOrders(accountId: string) {
    const response = await client.get(`/api/v1/accounts/${accountId}/standing-orders`)
    return response.data
  },
}
