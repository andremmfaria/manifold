import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  listAlarms,
  getAlarm,
  createAlarm,
  updateAlarm,
  deleteAlarm,
  muteAlarm,
  unmuteAlarm,
  getListAlarmsQueryKey,
  getGetAlarmQueryKey,
} from '@/generated/alarms/alarms'
import type { Alarm, AlarmCreateRequest, AlarmUpdateRequest } from '@/generated/models'

const PAGE_SIZE = 100

// Same truncation bug class as accounts (plan §8 Phase G task 4's accounts-pagination bullet):
// `AlarmList` is paginated (`total`/`page`/`page_size`); loop pages so a user with more alarms
// than one page never gets silently truncated.
async function fetchAllAlarms(): Promise<Alarm[]> {
  const items: Alarm[] = []
  let page = 1
  for (;;) {
    const result = await listAlarms({ page, page_size: PAGE_SIZE })
    if (result.status !== 200) throw new Error('failed to list alarms')
    items.push(...result.data.items)
    if (items.length >= result.data.total || result.data.items.length === 0) break
    page += 1
  }
  return items
}

export function useAlarms(enabled = true) {
  return useQuery({ queryKey: getListAlarmsQueryKey(), queryFn: fetchAllAlarms, enabled })
}

export function useAlarm(id: string) {
  return useQuery({
    queryKey: getGetAlarmQueryKey(id),
    queryFn: async () => {
      const result = await getAlarm(id)
      if (result.status !== 200) throw new Error('failed to load alarm')
      return result.data
    },
  })
}

export function useCreateAlarm() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (data: AlarmCreateRequest) => {
      const result = await createAlarm(data)
      if (result.status !== 201) throw new Error('failed to create alarm')
      return result.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: getListAlarmsQueryKey() }),
  })
}

export function useUpdateAlarm() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, data }: { id: string; data: AlarmUpdateRequest }) => {
      const result = await updateAlarm(id, data)
      if (result.status !== 200) throw new Error('failed to update alarm')
      return result.data
    },
    onSuccess: (_, { id }) => {
      qc.invalidateQueries({ queryKey: getListAlarmsQueryKey() })
      qc.invalidateQueries({ queryKey: getGetAlarmQueryKey(id) })
    },
  })
}

export function useDeleteAlarm() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const result = await deleteAlarm(id)
      if (result.status !== 200) throw new Error('failed to delete alarm')
      return result.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: getListAlarmsQueryKey() }),
  })
}

export function useMuteAlarm() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, mute_until }: { id: string; mute_until: string }) => {
      const result = await muteAlarm(id, { mute_until })
      if (result.status !== 200) throw new Error('failed to mute alarm')
      return result.data
    },
    onSuccess: (_, { id }) => {
      qc.invalidateQueries({ queryKey: getListAlarmsQueryKey() })
      qc.invalidateQueries({ queryKey: getGetAlarmQueryKey(id) })
    },
  })
}

export function useUnmuteAlarm() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const result = await unmuteAlarm(id)
      if (result.status !== 200) throw new Error('failed to unmute alarm')
      return result.data
    },
    onSuccess: (_, id) => {
      qc.invalidateQueries({ queryKey: getListAlarmsQueryKey() })
      qc.invalidateQueries({ queryKey: getGetAlarmQueryKey(id) })
    },
  })
}
