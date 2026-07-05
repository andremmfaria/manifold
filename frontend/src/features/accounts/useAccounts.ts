import { useQuery } from '@tanstack/react-query'
import {
  listAccounts,
  getAccount,
  getAccountBalances,
  getListAccountsQueryKey,
  getGetAccountQueryKey,
  getGetAccountBalancesQueryKey,
} from '@/generated/accounts/accounts'
import type { Account } from '@/generated/models'

// Contract max page_size is 100 (backend-node clamps to [1,100]); loop until every page has been
// fetched so a user with >page_size accounts never gets silently truncated (the exact bug this
// re-point fixes -- the old hand-written `accountsApi.list()` returned only `items` from page 1
// and dropped `total`/`page`/`page_size` entirely, see plan §8 Phase G task 4).
const PAGE_SIZE = 100

async function fetchAllAccounts(): Promise<Account[]> {
  const items: Account[] = []
  let page = 1
  for (;;) {
    const result = await listAccounts({ page, page_size: PAGE_SIZE })
    if (result.status !== 200) throw new Error('failed to list accounts')
    items.push(...result.data.items)
    if (items.length >= result.data.total || result.data.items.length === 0) break
    page += 1
  }
  return items
}

export function useAccounts() {
  return useQuery({ queryKey: getListAccountsQueryKey(), queryFn: fetchAllAccounts })
}

export function useAccount(accountId: string) {
  return useQuery({
    queryKey: getGetAccountQueryKey(accountId),
    queryFn: async () => {
      const result = await getAccount(accountId)
      if (result.status !== 200) throw new Error('failed to load account')
      return result.data
    },
  })
}

export function useBalanceHistory(accountId: string, range?: { from?: string; to?: string }) {
  return useQuery({
    queryKey: getGetAccountBalancesQueryKey(accountId, range),
    queryFn: async () => {
      const result = await getAccountBalances(accountId, range)
      if (result.status !== 200) throw new Error('failed to load balance history')
      return result.data
    },
  })
}
