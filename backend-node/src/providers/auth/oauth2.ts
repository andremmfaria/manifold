import { DefaultProviderAuth } from "./base.js";
import { ProviderAuthError } from "../exceptions.js";
import type { ProviderConnectionContext } from "../types.js";

/**
 * Node port of `manifold.providers.auth.oauth2.OAuth2CodeFlowAuth`. Uses global `fetch` (Node 24
 * has it built in) rather than adding an httpx-equivalent HTTP client dependency -- there is
 * nothing httpx does here (form-encoded POST, JSON response) that fetch can't.
 */
export class OAuth2CodeFlowAuth extends DefaultProviderAuth {
  constructor(
    private readonly options: {
      clientId: string;
      clientSecret: string;
      redirectUri: string;
      authorizeUrl: string;
      tokenUrl: string;
      scopes: string[];
    },
  ) {
    super();
  }

  override async getAuthUrl(context: ProviderConnectionContext): Promise<string> {
    const state = String(context.config.oauth_state ?? "");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: this.options.clientId,
      redirect_uri: this.options.redirectUri,
      scope: this.options.scopes.join(" "),
      state,
    });
    return `${this.options.authorizeUrl}?${query.toString()}`;
  }

  override async exchangeCode(
    context: ProviderConnectionContext,
    params: { code: string; state?: string | null },
  ): Promise<Record<string, unknown>> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: this.options.clientId,
      client_secret: this.options.clientSecret,
      redirect_uri: this.options.redirectUri,
      code: params.code,
      state: String(params.state ?? context.config.oauth_state ?? ""),
    });
    const response = await fetch(this.options.tokenUrl, { method: "POST", body });
    if (response.status >= 400) {
      throw new ProviderAuthError("provider auth failed", { status_code: response.status });
    }
    const payload = (await response.json()) as Record<string, unknown>;
    return withExpiry(payload);
  }

  override async refreshIfNeeded(
    context: ProviderConnectionContext,
  ): Promise<Record<string, unknown>> {
    const credentials = { ...context.credentials };
    const expiresAt = credentials.expires_at;
    if (!expiresAt) {
      return credentials;
    }
    const expiresDt = new Date(String(expiresAt).replace("Z", "+00:00"));
    if (expiresDt.getTime() - Date.now() > 5 * 60_000) {
      return credentials;
    }
    const refreshToken = credentials.refresh_token;
    if (!refreshToken) {
      throw new ProviderAuthError("refresh token missing");
    }
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: this.options.clientId,
      client_secret: this.options.clientSecret,
      refresh_token: String(refreshToken),
    });
    const response = await fetch(this.options.tokenUrl, { method: "POST", body });
    if (response.status >= 400) {
      throw new ProviderAuthError("provider auth failed", { status_code: response.status });
    }
    const payload = (await response.json()) as Record<string, unknown>;
    if (!("refresh_token" in payload)) {
      payload.refresh_token = refreshToken;
    }
    return withExpiry(payload);
  }

  override async prepareRequestHeaders(
    context: ProviderConnectionContext,
  ): Promise<Record<string, string>> {
    const token = String(context.credentials.access_token ?? "");
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  override async isValid(context: ProviderConnectionContext): Promise<boolean> {
    return Boolean(context.credentials.access_token || context.credentials.refresh_token);
  }
}

function withExpiry(payload: Record<string, unknown>): Record<string, unknown> {
  const expiresIn = Number(payload.expires_in ?? 3600);
  payload.expires_at = new Date(Date.now() + expiresIn * 1000).toISOString();
  return payload;
}
