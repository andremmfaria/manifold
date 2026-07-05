import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  getIdentitySuggestions,
  mergeIdentities,
  unmergeIdentity,
  dismissSuggestion,
  getGetIdentitySuggestionsQueryKey,
} from '@/generated/identities/identities'
import { getListAccountsQueryKey } from '@/generated/accounts/accounts'
import type { DismissSuggestionRequest, MergeRequest, UnmergeRequest } from '@/generated/models'

/**
 * Phase G task 4 fix: surface the real conflict detail (e.g. `accounts_must_share_owner` for a
 * cross-owner merge attempt, per backend-node/src/handlers/identities.ts) instead of a generic
 * "Failed to merge accounts" toast. Response bodies here follow the contract's
 * `{detail: string | {error, message?, fields?} | ValidationIssue[]}` envelope.
 */
function extractErrorDetail(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null || !('detail' in data)) return undefined
  const detail = (data as { detail?: unknown }).detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    return detail.map((d) => (typeof d?.msg === 'string' ? d.msg : JSON.stringify(d))).join('; ')
  }
  if (typeof detail === 'object' && detail !== null && 'error' in detail) {
    const d = detail as { error: string; message?: string }
    return d.message ?? d.error.replace(/_/g, ' ')
  }
  return undefined
}

export function useMergeSuggestions() {
  return useQuery({
    queryKey: getGetIdentitySuggestionsQueryKey(),
    queryFn: async () => {
      const result = await getIdentitySuggestions()
      return result.status === 200 ? result.data : { suggestions: [], aggregated: false as const }
    },
  })
}

export function useMergeAccounts() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (payload: MergeRequest) => {
      const result = await mergeIdentities(payload)
      if (result.status !== 200) {
        throw new Error(extractErrorDetail(result.data) ?? 'Failed to merge accounts')
      }
      return result.data
    },
    onSuccess: () => {
      toast.success('Accounts merged successfully')
      qc.invalidateQueries({ queryKey: getListAccountsQueryKey() })
      qc.invalidateQueries({ queryKey: getGetIdentitySuggestionsQueryKey() })
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to merge accounts')
    },
  })
}

export function useUnmergeAccount() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (payload: UnmergeRequest) => {
      const result = await unmergeIdentity(payload)
      if (result.status !== 200) {
        throw new Error(extractErrorDetail(result.data) ?? 'Failed to unmerge account')
      }
      return result.data
    },
    onSuccess: () => {
      toast.success('Account unmerged successfully')
      qc.invalidateQueries({ queryKey: getListAccountsQueryKey() })
      qc.invalidateQueries({ queryKey: getGetIdentitySuggestionsQueryKey() })
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to unmerge account')
    },
  })
}

export function useDismissSuggestion() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (payload: DismissSuggestionRequest) => {
      const result = await dismissSuggestion(payload)
      if (result.status !== 200) throw new Error('dismiss failed')
      return result.data
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: getGetIdentitySuggestionsQueryKey() })
    },
    onError: () => {
      toast.error('Failed to dismiss suggestion')
    },
  })
}
