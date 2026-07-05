import { DefaultProviderAuth } from "./base.js";
import type { ProviderConnectionContext } from "../types.js";

/** Node port of `manifold.providers.auth.api_key.ApiKeyAuth`. */
export class ApiKeyAuth extends DefaultProviderAuth {
  constructor(private readonly headerName: string = "x-api-key") {
    super();
  }

  override async prepareRequestHeaders(
    context: ProviderConnectionContext,
  ): Promise<Record<string, string>> {
    const token = String(context.credentials.api_key ?? context.config.api_key ?? "");
    return token ? { [this.headerName]: token } : {};
  }

  override async isValid(context: ProviderConnectionContext): Promise<boolean> {
    return Boolean(context.credentials.api_key || context.config.api_key);
  }
}
