import { OAuth2CodeFlowAuth } from "../auth/oauth2.js";

/**
 * Node port of `manifold.providers.truelayer.auth.build_auth`. `TrueLayerSettings` is a narrow
 * slice of the future `config.ts` (Phase F2 doesn't own app-wide config loading -- callers supply
 * these five values, sourced however the composition root reads env vars).
 */
export interface TrueLayerSettings {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  sandbox: boolean;
}

/** `truelayer-sandbox.com` vs `truelayer.com` host switch, exact scope list and order. */
export function buildTrueLayerAuth(settings: TrueLayerSettings): OAuth2CodeFlowAuth {
  const authHost = settings.sandbox
    ? "https://auth.truelayer-sandbox.com"
    : "https://auth.truelayer.com";
  return new OAuth2CodeFlowAuth({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: settings.redirectUri,
    authorizeUrl: `${authHost}/`,
    tokenUrl: `${authHost}/connect/token`,
    scopes: [
      "accounts",
      "balance",
      "transactions",
      "direct_debits",
      "standing_orders",
      "offline_access",
    ],
  });
}

/** Reads TrueLayer settings from `process.env`, matching `config.py`'s `Settings` field defaults
 *  (`truelayer_client_id`/`truelayer_client_secret`/`truelayer_redirect_uri` default to `""`,
 *  `truelayer_sandbox` defaults to `false`). */
export function trueLayerSettingsFromEnv(): TrueLayerSettings {
  return {
    clientId: process.env.TRUELAYER_CLIENT_ID ?? "",
    clientSecret: process.env.TRUELAYER_CLIENT_SECRET ?? "",
    redirectUri: process.env.TRUELAYER_REDIRECT_URI ?? "",
    sandbox: (process.env.TRUELAYER_SANDBOX ?? "").toLowerCase() === "true",
  };
}
