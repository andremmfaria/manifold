import { defineConfig } from 'orval'

// Generated react-query client for the parity contract (Phase D), proxied through the Vite
// dev-server's `/api` proxy to backend-node (Phase G task 1 re-point). Regenerate via
// `npm run generate -w frontend` (or `turbo run generate`) whenever `api/dist/openapi.json`
// changes — never hand-edit anything under `src/generated/`.
export default defineConfig({
  manifoldApi: {
    input: {
      target: '../api/dist/openapi.json',
    },
    output: {
      mode: 'tags-split',
      target: 'src/generated/api-client.ts',
      schemas: 'src/generated/models',
      client: 'react-query',
      httpClient: 'fetch',
      // The contract's operation paths already include the `/api/v1/...` prefix (see
      // api/dist/openapi.json), and the Vite dev-server proxies `/api/*` straight through to
      // backend-node with no path rewrite (vite.config.ts) — so no additional baseUrl prefix here.
      baseUrl: '',
      override: {
        mutator: {
          path: 'src/lib/api-fetch.ts',
          name: 'apiFetch',
        },
      },
    },
  },
})
