import { QueryClient } from '@tanstack/react-query'

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      // Always refetch when a query's component mounts (i.e. on page navigation),
      // so every page shows the most up-to-date backend data rather than a stale
      // cache. staleTime still suppresses redundant refetches within a mounted page.
      refetchOnMount: 'always',
      retry: 1,
      staleTime: 30_000,
    },
  },
})
