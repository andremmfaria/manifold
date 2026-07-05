import { ApiKeyAuth } from "../auth/api-key.js";
import { BasicAuth } from "../auth/basic.js";
import { BearerTokenAuth } from "../auth/bearer.js";
import { NoAuth } from "../auth/noauth.js";
import type { BaseProviderAuth } from "../auth/base.js";

/** Node port of `manifold.providers.json_provider.auth.build_auth`. */
export function buildJsonProviderAuth(mode: string | null | undefined): BaseProviderAuth {
  const normalized = (mode ?? "none").toLowerCase();
  if (normalized === "api_key") {
    return new ApiKeyAuth();
  }
  if (normalized === "bearer") {
    return new BearerTokenAuth();
  }
  if (normalized === "basic") {
    return new BasicAuth();
  }
  return new NoAuth();
}
