import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { connectionsApi, type ConnectionUpdatePayload } from '@/api/connections'

export function useConnections() {
  return useQuery({ queryKey: ['connections'], queryFn: connectionsApi.list })
}

export function useSyncConnection() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (connectionId: string) => connectionsApi.sync(connectionId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['connections'] })
    },
  })
}

export function useUpdateConnection() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      connectionId,
      payload,
    }: {
      connectionId: string
      payload: ConnectionUpdatePayload
    }) => connectionsApi.update(connectionId, payload),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['connections'] })
    },
  })
}

export function useRemoveConnection() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (connectionId: string) => connectionsApi.remove(connectionId),
    onSuccess: async () => {
      // Removing a provider cascades on the backend (accounts, cards, transactions,
      // balances, direct debits, standing orders, identities, dashboard totals…),
      // so invalidate every cached query rather than just connections — any other
      // query key may now hold rows that no longer exist.
      await queryClient.invalidateQueries()
    },
  })
}
