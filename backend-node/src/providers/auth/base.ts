import type { ProviderConnectionContext } from "../types.js";

/**
 * Node port of `manifold.providers.auth.base.BaseProviderAuth`. Default no-op implementations
 * match Python's ABC exactly -- `getAuthUrl` returns `null`, `refreshIfNeeded` returns the
 * context's credentials unchanged, `isValid` is always `true`, `exchangeCode`'s default just
 * echoes `{code, state}` back (only ever overridden by `OAuth2CodeFlowAuth` in practice).
 */
export interface BaseProviderAuth {
  getAuthUrl(context: ProviderConnectionContext): Promise<string | null>;
  exchangeCode(
    context: ProviderConnectionContext,
    params: { code: string; state?: string | null },
  ): Promise<Record<string, unknown>>;
  prepareRequestHeaders(context: ProviderConnectionContext): Promise<Record<string, string>>;
  refreshIfNeeded(context: ProviderConnectionContext): Promise<Record<string, unknown>>;
  isValid(context: ProviderConnectionContext): Promise<boolean>;
}

export abstract class DefaultProviderAuth implements BaseProviderAuth {
  async getAuthUrl(_context: ProviderConnectionContext): Promise<string | null> {
    return null;
  }

  async exchangeCode(
    _context: ProviderConnectionContext,
    params: { code: string; state?: string | null },
  ): Promise<Record<string, unknown>> {
    return { code: params.code, state: params.state ?? null };
  }

  async prepareRequestHeaders(
    _context: ProviderConnectionContext,
  ): Promise<Record<string, string>> {
    return {};
  }

  async refreshIfNeeded(context: ProviderConnectionContext): Promise<Record<string, unknown>> {
    return context.credentials;
  }

  async isValid(_context: ProviderConnectionContext): Promise<boolean> {
    return true;
  }
}
