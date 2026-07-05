/**
 * Phase F1 "providers" resource-group handler module -- port of `api/providers.py` (2 operations).
 *
 * `listProviders` is a static/simple list: `providers.py::list_providers` never touches a
 * connection row, just the in-process provider registry's declared metadata (auth kind, supported
 * feature flags) -- no scope, no DEK context, no entity at all.
 *
 * `providerCallback` (C-4) is on F0's public allowlist (`middleware/auth.ts::PUBLIC_ROUTES`,
 * `GET /api/v1/providers/{type}/callback`) -- this route runs BEFORE the auth chain, so it forks
 * its own `EntityManager` via `deps.forkEm()` rather than reading `req.authEm` (which won't be
 * set). The token-exchange + DEK-context + redirect-URL logic itself is NOT reimplemented here --
 * `providers/index.ts::completeOAuthCallback` (already built by the concurrent providers-tier
 * agent, specifically FOR this route to call into per its own doc comment) owns all of that; this
 * handler is just the HTTP seam: fork an EM, call it, then issue a real redirect.
 *
 * CONTRACT NOTE (delta worth flagging): the generated contract (`api-types.d.ts`) still declares
 * this operation's only success response as `200 application/json ProviderCallbackResponse`, but
 * the plan (C-4, `manifold-design-migration.md` §8 Phase F2 task 2 + its acceptance criterion)
 * requires an actual HTTP redirect, not a JSON body -- a carried-over Python-schema artifact the
 * contract never got amended for once the redirect decision was made. Verified empirically (not
 * just by reading source) that this is safe under `validateResponses: true`:
 * `express-openapi-validator`'s response validator (`middlewares/openapi.response.validator.js`)
 * only intercepts responses sent via `res.json()` (it patches `res.json`, not `res.send`/
 * `res.redirect`) -- `res.redirect()` never calls `res.json()` internally, so a 302 here is never
 * checked against the (stale) 200-JSON-only schema and never 500s.
 */
import type { RequestHandler } from "express";

import { completeOAuthCallback } from "../providers/index.js";
import { registerAllProviders, registry } from "../providers/registry.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

/** `config.py::Settings.frontend_url` equivalent -- read directly at this module's own
 *  composition-root boundary, matching `jobs/config.ts`'s established convention (no shared
 *  app-wide config module exists yet in this port; every phase-owned module reads its own env
 *  vars where it needs them). */
function frontendUrlFromEnv(): string {
  return process.env.FRONTEND_URL ?? "http://localhost:3000";
}

export function createProvidersHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { forkEm, secretKey } = deps;

  const listProviders: RequestHandler = (_req, res, next) => {
    void (async () => {
      registerAllProviders();
      const items = registry.listTypes().map((providerType) => {
        const provider = registry.get(providerType);
        return {
          type: provider.providerType,
          provider_type: provider.providerType,
          display_name: provider.displayName,
          auth_kind: provider.authKind,
          supports_pending: provider.supportsPending,
          supports_direct_debits: provider.supportsDirectDebits,
          supports_cards: provider.supportsCards,
          supports_standing_orders: provider.supportsStandingOrders,
          configured: provider.isConfigured(),
        };
      });
      res.status(200).json(items);
    })().catch(next);
  };

  const providerCallback: RequestHandler = (req, res, next) => {
    void (async () => {
      const providerType = String(req.params.provider_type);
      const code = String(req.query.code ?? "");
      const state = String(req.query.state ?? "");
      const em = forkEm();

      const { redirectUrl } = await completeOAuthCallback(providerType, {
        em,
        code,
        state,
        secretKey,
        frontendUrl: frontendUrlFromEnv(),
      });
      res.redirect(302, redirectUrl);
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/providers", listProviders),
      route("get", "/api/v1/providers/:provider_type/callback", providerCallback),
    ],
  };
}
