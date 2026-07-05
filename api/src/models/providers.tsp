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
}

model ProviderCallbackResponse {
  status: string;
  redirect: string;
}
