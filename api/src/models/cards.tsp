import "@typespec/http";
import "./accounts.tsp";

using TypeSpec.Http;

namespace Manifold;

model Card {
  id: string;
  provider_connection_id: string;
  account_id?: string;
  provider_card_id?: string;
  display_name?: string;
  card_network?: string;
  partial_card_number?: string;
  currency?: string;
  credit_limit?: DecimalString;
  created_at: utcDateTime;
  updated_at: utcDateTime;
}
