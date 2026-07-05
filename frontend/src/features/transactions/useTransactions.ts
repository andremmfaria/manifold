import { useQuery } from '@tanstack/react-query'
import { listTransactions, getListTransactionsQueryKey } from '@/generated/transactions/transactions'
import type { ListTransactionsParams } from '@/generated/models'

// R-b parity extension (plan §8 Phase D / Phase G task 4): `account_id`/`status` were the only
// server-side filters the live Python API supported; the Node contract adds `from`/`to`
// (date-range), `currency`, and `search` (description/merchant, case-insensitive) as real
// server-side params -- see `routes/transactions/index.tsx` for what moved from client-side
// filtering to these.
export function useTransactions(filters?: ListTransactionsParams) {
  return useQuery({
    queryKey: getListTransactionsQueryKey(filters),
    queryFn: async () => {
      const result = await listTransactions(filters)
      if (result.status !== 200) throw new Error('failed to list transactions')
      return result.data
    },
  })
}
