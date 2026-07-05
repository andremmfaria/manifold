/**
 * @deprecated Phase G task 2: superseded by `src/generated/cards/cards.ts`. Kept for rollback
 * safety per the plan, not for new use.
 */
import { client } from './client'

export const cardsApi = {
  async list() {
    const response = await client.get('/api/v1/cards')
    return response.data
  },
  async get(cardId: string) {
    const response = await client.get(`/api/v1/cards/${cardId}`)
    return response.data
  },
  async listTransactions(cardId: string) {
    const response = await client.get(`/api/v1/cards/${cardId}/transactions`)
    return response.data
  },
  async listBalances(cardId: string) {
    const response = await client.get(`/api/v1/cards/${cardId}/balances`)
    return response.data
  },
}
