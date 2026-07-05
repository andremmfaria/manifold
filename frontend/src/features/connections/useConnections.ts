import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  listConnections,
  createConnection,
  oauthStart,
  updateConnection,
  deleteConnection,
  triggerConnectionSync,
  listConnectionSyncRuns,
  getConnectionAuthUrl,
  importConnectionJson,
  getListConnectionsQueryKey,
  getListConnectionSyncRunsQueryKey,
} from '@/generated/connections/connections'
import type {
  ConnectionCreateRequest,
  ConnectionUpdateRequest,
  OAuthStartRequest,
} from '@/generated/models'

export function useConnections() {
  return useQuery({
    queryKey: getListConnectionsQueryKey(),
    queryFn: async () => {
      const result = await listConnections()
      if (result.status !== 200) throw new Error('failed to list connections')
      return result.data
    },
  })
}

export function useCreateConnection() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (data: ConnectionCreateRequest) => {
      const result = await createConnection(data)
      if (result.status !== 201) throw new Error('failed to create connection')
      return result.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: getListConnectionsQueryKey() }),
  })
}

export function useOAuthStart() {
  return useMutation({
    mutationFn: async (data: OAuthStartRequest) => {
      const result = await oauthStart(data)
      if (result.status !== 200) throw new Error('failed to start OAuth flow')
      return result.data
    },
  })
}

export function useSyncConnection() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (connectionId: string) => {
      const result = await triggerConnectionSync(connectionId)
      if (result.status !== 202) throw new Error('failed to trigger sync')
      return result.data
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: getListConnectionsQueryKey() })
    },
  })
}

export function useImportConnectionJson() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ connectionId, file }: { connectionId: string; file: File }) => {
      // The generated body type is `{ file: string }` (the OpenAPI multipart schema types the
      // part as a string), but the mutator appends whatever value is given straight into a
      // FormData -- a real File/Blob works identically to a string there, so the cast is safe.
      const result = await importConnectionJson(connectionId, { file: file as unknown as string })
      if (result.status !== 202) throw new Error('failed to import JSON file')
      return result.data
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: getListConnectionsQueryKey() })
    },
  })
}

export function useUpdateConnection() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      connectionId,
      payload,
    }: {
      connectionId: string
      payload: ConnectionUpdateRequest
    }) => {
      const result = await updateConnection(connectionId, payload)
      if (result.status !== 200) throw new Error('failed to update connection')
      return result.data
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: getListConnectionsQueryKey() })
    },
  })
}

export function useRemoveConnection() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (connectionId: string) => {
      const result = await deleteConnection(connectionId)
      if (result.status !== 204) throw new Error('failed to remove connection')
      return result.data
    },
    onSuccess: async () => {
      // Removing a provider cascades on the backend (accounts, cards, transactions,
      // balances, direct debits, standing orders, identities, dashboard totals…),
      // so invalidate every cached query rather than just connections — any other
      // query key may now hold rows that no longer exist.
      await queryClient.invalidateQueries()
    },
  })
}

export function useConnectionSyncRuns(connectionId: string) {
  return useQuery({
    queryKey: getListConnectionSyncRunsQueryKey(connectionId),
    queryFn: async () => {
      const result = await listConnectionSyncRuns(connectionId)
      if (result.status !== 200) throw new Error('failed to list sync runs')
      return result.data.items
    },
  })
}

/**
 * Re-authorize (Phase G task 4 fix, previously entirely unwired): fetches a fresh OAuth
 * `auth_url` for an already-existing connection whose auth has gone stale
 * (`auth_status !== 'connected'` -- see `refresh_failed`/`consent_expired` in
 * jobs/sync-orchestration.ts) and hands it to the caller to redirect the browser to.
 */
export function useReauthorizeConnection() {
  return useMutation({
    mutationFn: async (connectionId: string) => {
      const result = await getConnectionAuthUrl(connectionId)
      if (result.status !== 200) throw new Error('failed to get re-authorization URL')
      return result.data
    },
  })
}
