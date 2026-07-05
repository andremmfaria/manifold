import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

model ProviderTypeResponse {
  type: string;
  provider_type: string;
  display_name: string;
  auth_kind: string;
  supports_pending: boolean;
  supports_direct_debits: boolean;
  supports_cards: boolean;
  supports_standing_orders: boolean;
  /** Phase I.10 (plan §9 item 10): whether this provider's required config (credentials, API
   * keys) is actually present -- verified missing from the Python response shape before adding
   * this (providers.py::list_providers never included it). `true` for providers with nothing
   * external to configure (e.g. JSON's file-based import). */
  configured: boolean;
}

model ProviderCallbackResponse {
  status: string;
  redirect: string;
}
