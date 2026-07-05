import "@typespec/http";
import "./accounts.tsp";

using TypeSpec.Http;

namespace Manifold;

model DirectDebit {
  id: string;
  account_id: string;
  provider_mandate_id?: string;
  name: string;
  status?: string;
  amount?: DecimalString;
  currency?: string;
  frequency?: string;
  reference?: string;
  last_payment_date?: string;
  next_payment_date?: string;
  next_payment_amount?: DecimalString;
  created_at: utcDateTime;
  updated_at: utcDateTime;
}
