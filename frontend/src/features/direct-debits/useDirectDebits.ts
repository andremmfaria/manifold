import { useQuery } from '@tanstack/react-query'
import {
  listDirectDebits,
  getListDirectDebitsQueryKey,
} from '@/generated/direct-debits/direct-debits'

// R-a parity extension (plan §8 Phase D / Phase G task 2): fans out across every account the
// caller can access via an AccountAccess grant, not just their own first account -- replaces the
// old per-account `accountsApi.directDebits(accountId)` call (see routes/direct-debits/index.tsx,
// which previously only ever showed `accounts[0]`'s direct debits).
export function useDirectDebits() {
  return useQuery({
    queryKey: getListDirectDebitsQueryKey(),
    queryFn: async () => {
      const result = await listDirectDebits()
      if (result.status !== 200) throw new Error('failed to list direct debits')
      return result.data
    },
  })
}
