import { DefaultProviderAuth } from "./base.js";
import type { ProviderConnectionContext } from "../types.js";

/** Node port of `manifold.providers.auth.basic.BasicAuth`. */
export class BasicAuth extends DefaultProviderAuth {
  override async prepareRequestHeaders(
    context: ProviderConnectionContext,
  ): Promise<Record<string, string>> {
    const username = String(context.credentials.username ?? context.config.username ?? "");
    const password = String(context.credentials.password ?? context.config.password ?? "");
    if (!username) {
      return {};
    }
    const raw = Buffer.from(`${username}:${password}`, "utf8").toString("base64");
    return { Authorization: `Basic ${raw}` };
  }

  override async isValid(context: ProviderConnectionContext): Promise<boolean> {
    return Boolean(context.credentials.username || context.config.username);
  }
}
