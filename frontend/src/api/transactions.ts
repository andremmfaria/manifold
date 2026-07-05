/**
 * @deprecated Phase G task 2: superseded by `src/generated/transactions/transactions.ts`. Kept
 * for rollback safety per the plan, not for new use.
 */
import { client } from './client'

export const transactionsApi = {
  async list(params?: Record<string, string>) {
    const response = await client.get('/api/v1/transactions', { params })
    return response.data
  },
}
