import { useQuery } from '@tanstack/react-query'
import {
  listCards,
  getCard,
  getCardTransactions,
  getCardBalances,
  getListCardsQueryKey,
  getGetCardQueryKey,
  getGetCardTransactionsQueryKey,
  getGetCardBalancesQueryKey,
} from '@/generated/cards/cards'

export function useCards() {
  return useQuery({
    queryKey: getListCardsQueryKey(),
    queryFn: async () => {
      const result = await listCards()
      if (result.status !== 200) throw new Error('failed to list cards')
      return result.data
    },
  })
}

export function useCard(cardId: string) {
  return useQuery({
    queryKey: getGetCardQueryKey(cardId),
    queryFn: async () => {
      const result = await getCard(cardId)
      if (result.status !== 200) throw new Error('failed to load card')
      return result.data
    },
  })
}

export function useCardTransactions(cardId: string) {
  return useQuery({
    queryKey: getGetCardTransactionsQueryKey(cardId),
    queryFn: async () => {
      const result = await getCardTransactions(cardId)
      if (result.status !== 200) throw new Error('failed to load card transactions')
      return result.data
    },
  })
}

export function useCardBalances(cardId: string) {
  return useQuery({
    queryKey: getGetCardBalancesQueryKey(cardId),
    queryFn: async () => {
      const result = await getCardBalances(cardId)
      if (result.status !== 200) throw new Error('failed to load card balances')
      return result.data
    },
  })
}
