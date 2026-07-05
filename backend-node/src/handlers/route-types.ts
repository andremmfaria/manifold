/**
 * Shared route-registration convention for every Phase F1 handler module
 * (`backend-node/src/handlers/<resource-group>.ts`). Each module exports a `routes: HandlerRoute[]`
 * array instead of mounting itself on an `Express` app directly -- `app.ts` is the single place
 * that knows the final mount order (openapi-validator -> auth middleware -> routes -> error
 * handlers), so handler modules stay agnostic of app assembly and are trivially unit-testable in
 * isolation (build a tiny app, mount just this module's routes, done).
 *
 * `path` uses Express's own `:param` syntax (NOT the OpenAPI `{param}` syntax) -- it must match
 * the contract's path exactly once `{x}` is translated to `:x`, since `express-openapi-validator`
 * resolves the operation by the incoming request's method+path against `api/dist/openapi.json`,
 * independent of how Express itself routes it.
 */
import type { RequestHandler } from "express";
import type { EntityManager } from "@mikro-orm/core";

import type { JobsClient } from "../jobs/client.js";

export type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

/**
 * Common construction dependencies every `create<X>Handlers(deps)` factory in `src/handlers/`
 * accepts (a superset -- each module destructures only what it needs). Kept in one place so
 * `app.ts` can build a single `deps` object and hand the same reference to every handler module,
 * rather than each module inventing its own ad hoc constructor shape.
 *
 * `forkEm`/`secretKey` back Phase F0's per-request/per-owner DEK helpers (`auth/dek.ts`,
 * `auth/scope.ts`) -- handlers call those helpers, they never derive a DEK themselves.
 * `jobsClient` is the Phase F2.4 BullMQ-backed enqueue seam (`jobs/client.ts`) -- defaults to
 * `NoopJobsClient` outside of production wiring/tests that inject a real one.
 */
export interface HandlerDeps {
  forkEm: () => EntityManager;
  secretKey: string;
  appEnv: string;
  jobsClient: JobsClient;
}

export interface HandlerRoute {
  method: HttpMethod;
  /** Express path syntax, e.g. `/api/v1/accounts/:account_id`. */
  path: string;
  /** Final entry is the "real" handler; any earlier entries are route-local gates
   *  (e.g. `requireSuperadmin`) -- F0 middleware, never re-implemented here. */
  handlers: RequestHandler[];
}

export function route(
  method: HttpMethod,
  path: string,
  ...handlers: RequestHandler[]
): HandlerRoute {
  return { method, path, handlers };
}
