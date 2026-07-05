/**
 * Provider tier barrel + the one HTTP-facing service this phase owns directly: OAuth callback
 * completion (plan §8 Phase F2 task 2, C-4). `completeOAuthCallback` is the seam the concurrent
 * handler-layer agent's `GET /providers/{type}/callback` route (F0 public-allowlisted, F1 route
 * shell) calls into -- it never talks to the provider registry, `OAuthState`, or DEK contexts
 * itself. Deliberately designed to NEVER reject: every expected AND unexpected failure mode
 * (invalid/expired state, unknown provider type, a token-exchange error, a missing re-auth
 * connection) resolves to the same `{redirectUrl}` shape with `connection_status=error`, because
 * this is a browser-redirect endpoint -- a raw 500 JSON body here would strand the user on a
 * blank error page instead of bouncing them back to the connect page, which is strictly worse
 * than the Python source's own behavior (which 400s on invalid/expired state but would 500
 * uncaught on an unregistered provider type -- a gap this port deliberately closes rather than
 * reproduces, since "always redirect" is the entire point of C-4 wiring this as a redirect
 * response in the first place).
 */
import type { EntityManager } from "@mikro-orm/core";

import { withUserDek } from "../auth/dek.js";
import { OAuthState } from "../entities/oauth.js";
import { ProviderConnection } from "../entities/accounts.js";
import { User } from "../entities/users.js";
import { registerAllProviders, registry } from "./registry.js";
import type { ProviderConnectionContext } from "./types.js";

export { registry, registerAllProviders } from "./registry.js";
export type { Provider } from "./base.js";
export * from "./types.js";
export * from "./exceptions.js";

interface OAuthStateRow {
  id: string;
  provider_type: string;
  connection_id: string | null;
  user_id: string;
  expires_at: string | number | Date;
}

export interface CompleteOAuthCallbackParams {
  em: EntityManager;
  code: string;
  state: string;
  secretKey: string;
  /** `Settings.frontend_url` (`config.py`) -- the base URL the OAuth callback redirects back to. */
  frontendUrl: string;
}

export interface CompleteOAuthCallbackResult {
  redirectUrl: string;
}

function connectPageUrl(frontendUrl: string, status: "success" | "error"): string {
  const base = frontendUrl.replace(/\/+$/, "");
  return `${base}/connections/connect?connection_status=${status}`;
}

/**
 * Port of `providers.py::provider_callback`. `providerType` (the URL path param) selects which
 * registered adapter handles the token exchange; the DB's own `oauth_states.provider_type` column
 * (not the URL) is what gets written onto the `ProviderConnectionContext`/new connection row --
 * matching the Python source's own split exactly (a deliberate-looking, if slightly odd, choice
 * there: trust the stored state for data, trust the URL for dispatch).
 */
export async function completeOAuthCallback(
  providerType: string,
  params: CompleteOAuthCallbackParams,
): Promise<CompleteOAuthCallbackResult> {
  const { em, code, state, secretKey, frontendUrl } = params;
  const errorRedirect = { redirectUrl: connectPageUrl(frontendUrl, "error") };

  try {
    registerAllProviders();
    const provider = registry.get(providerType);

    const rows = (await em
      .getConnection()
      .execute(
        "select id, provider_type, connection_id, user_id, expires_at from oauth_states where state = ?",
        [state],
      )) as OAuthStateRow[];
    const stateRow = rows[0];
    if (stateRow === undefined) {
      return errorRedirect;
    }
    const expiresAt = new Date(stateRow.expires_at);
    if (expiresAt.getTime() <= Date.now()) {
      return errorRedirect;
    }
    const ownerUserId = String(stateRow.user_id);

    const connectionId = await withUserDek(em, ownerUserId, secretKey, async (ownerEm) => {
      const oauthState = await ownerEm.findOne(OAuthState, { id: stateRow.id });
      if (oauthState === null) {
        return null;
      }

      let connection: ProviderConnection;
      if (stateRow.connection_id === null) {
        // Branch A -- first connect: CREATE.
        const context: ProviderConnectionContext = {
          id: "",
          userId: ownerUserId,
          providerType: stateRow.provider_type,
          credentials: {},
          config: { oauth_state: state },
        };
        const tokenPayload = await provider.exchangeCode(context, { code, state });
        connection = ownerEm.create(ProviderConnection, {
          user: ownerEm.getReference(User, ownerUserId),
          providerType: stateRow.provider_type,
          displayName: oauthState.displayName ?? null,
          status: "active",
          authStatus: "connected",
          credentialsEncrypted: tokenPayload,
          config: {},
        });
        if (tokenPayload.expires_at) {
          connection.consentExpiresAt = new Date(
            String(tokenPayload.expires_at).replace("Z", "+00:00"),
          );
        }
        ownerEm.persist(connection);
      } else {
        // Branch B -- re-auth: UPDATE the existing connection.
        const existing = await ownerEm.findOne(ProviderConnection, { id: stateRow.connection_id });
        if (existing === null) {
          return null;
        }
        connection = existing;
        const context: ProviderConnectionContext = {
          id: String(connection.id),
          userId: String(ownerUserId),
          providerType: connection.providerType,
          credentials: (connection.credentialsEncrypted as Record<string, unknown>) ?? {},
          config: (connection.config as Record<string, unknown>) ?? {},
        };
        const tokenPayload = await provider.exchangeCode(context, { code, state });
        connection.credentialsEncrypted = tokenPayload;
        if (tokenPayload.expires_at) {
          connection.consentExpiresAt = new Date(
            String(tokenPayload.expires_at).replace("Z", "+00:00"),
          );
        }
        connection.status = "active";
        connection.authStatus = "connected";
      }

      ownerEm.remove(oauthState);
      await ownerEm.flush();
      return connection.id;
    });

    if (connectionId === null) {
      return errorRedirect;
    }
    return { redirectUrl: connectPageUrl(frontendUrl, "success") };
  } catch {
    return errorRedirect;
  }
}
