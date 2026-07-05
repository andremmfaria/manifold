import { useQuery } from '@tanstack/react-query'
import {
  listStandingOrders,
  getListStandingOrdersQueryKey,
} from '@/generated/standing-orders/standing-orders'

// R-a parity extension (plan §8 Phase D / Phase G task 2): fans out across every account the
// caller can access via an AccountAccess grant, not just their own first account -- replaces the
// old per-account `accountsApi.standingOrders(accountId)` call (see routes/standing-orders/index.tsx,
// which previously only ever showed `accounts[0]`'s standing orders).
export function useStandingOrders() {
  return useQuery({
    queryKey: getListStandingOrdersQueryKey(),
    queryFn: async () => {
      const result = await listStandingOrders()
      if (result.status !== 200) throw new Error('failed to list standing orders')
      return result.data
    },
  })
}
