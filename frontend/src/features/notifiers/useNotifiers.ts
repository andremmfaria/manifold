import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  listNotifiers,
  createNotifier,
  updateNotifier,
  deleteNotifier,
  testNotifier,
  listNotifierDeliveries,
  getListNotifiersQueryKey,
  getListNotifierDeliveriesQueryKey,
} from '@/generated/notifiers/notifiers'
import type { NotifierCreateRequest, NotifierUpdateRequest } from '@/generated/models'

export function useNotifiers() {
  return useQuery({
    queryKey: getListNotifiersQueryKey(),
    queryFn: async () => {
      const result = await listNotifiers()
      if (result.status !== 200) throw new Error('failed to list notifiers')
      return result.data
    },
  })
}

export function useCreateNotifier() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (data: NotifierCreateRequest) => {
      const result = await createNotifier(data)
      if (result.status !== 201) throw new Error('failed to create notifier')
      return result.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: getListNotifiersQueryKey() }),
  })
}

export function useUpdateNotifier() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, data }: { id: string; data: NotifierUpdateRequest }) => {
      const result = await updateNotifier(id, data)
      if (result.status !== 200) throw new Error('failed to update notifier')
      return result.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: getListNotifiersQueryKey() }),
  })
}

export function useDeleteNotifier() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const result = await deleteNotifier(id)
      if (result.status !== 200) {
        // Surface the conflict detail (e.g. still-assigned-to-alarms) rather than a generic
        // toast -- Phase G task 4's conflict-detail-surfacing requirement.
        const detail =
          result.status === 409
            ? typeof result.data.detail === 'string'
              ? result.data.detail
              : (result.data.detail?.message ?? 'Notifier is still in use')
            : 'failed to delete notifier'
        throw new Error(detail)
      }
      return result.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: getListNotifiersQueryKey() }),
  })
}

export function useTestNotifier() {
  return useMutation({
    mutationFn: async (id: string) => {
      const result = await testNotifier(id)
      if (result.status !== 200) throw new Error('failed to send test notification')
      return result.data
    },
  })
}

export function useNotifierDeliveries(notifierId: string, enabled: boolean) {
  return useQuery({
    queryKey: getListNotifierDeliveriesQueryKey(notifierId),
    queryFn: async () => {
      const result = await listNotifierDeliveries(notifierId)
      if (result.status !== 200) throw new Error('failed to list notifier deliveries')
      return result.data
    },
    enabled,
  })
}
