import { createManifoldClient } from "@manifold/api";

/**
 * The only way the SPA talks to the backend (system-design.md §11) — every
 * request/response type comes from the generated `@manifold/api` client,
 * never a hand-written interface. `/api` prefix deliberately does not
 * overlap with the SPA's own page routes (`/accounts`, `/transactions`,
 * `/connections` exist as both API resources and SPA pages) — the dev/
 * preview server proxies `/api/*` to the backend, stripping the prefix
 * (vite.config.ts); production serves both behind the same reverse-proxy
 * origin under the same `/api` convention (Milestone 9).
 */
export const apiClient = createManifoldClient("/api");
