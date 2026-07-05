import { DefaultProviderAuth } from "./base.js";
import type { ProviderConnectionContext } from "../types.js";

/** Node port of `manifold.providers.auth.bearer.BearerTokenAuth`. */
export class BearerTokenAuth extends DefaultProviderAuth {
  override async prepareRequestHeaders(
    context: ProviderConnectionContext,
  ): Promise<Record<string, string>> {
    const token = String(context.credentials.access_token ?? context.config.access_token ?? "");
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  override async isValid(context: ProviderConnectionContext): Promise<boolean> {
    return Boolean(context.credentials.access_token || context.config.access_token);
  }
}
