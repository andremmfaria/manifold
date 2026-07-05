import "@typespec/http";
import "./accounts.tsp";

using TypeSpec.Http;

namespace Manifold;

model StandingOrder {
  id: string;
  account_id: string;
  provider_standing_order_id?: string;
  reference?: string;
  status?: string;
  currency?: string;
  frequency?: string;
  first_payment_date?: string;
  first_payment_amount?: DecimalString;
  next_payment_date?: string;
  next_payment_amount?: DecimalString;
  final_payment_date?: string;
  final_payment_amount?: DecimalString;
  previous_payment_date?: string;
  previous_payment_amount?: DecimalString;
  created_at: utcDateTime;
  updated_at: utcDateTime;
}
