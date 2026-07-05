import "@typespec/http";
import "./accounts.tsp";

using TypeSpec.Http;

namespace Manifold;

model RecurrenceProfile {
  id: string;
  account_id: string;
  label?: string;
  merchant_pattern?: string;
  amount_mean?: DecimalString;
  amount_stddev?: DecimalString;
  cadence_days?: int32;
  cadence_stddev?: float64;
  confidence?: float64;
  first_seen?: utcDateTime;
  last_seen?: utcDateTime;
  next_predicted_at?: utcDateTime;
  next_predicted_amount?: DecimalString;
  status?: string;
  data_source?: string;
  created_at: utcDateTime;
  updated_at: utcDateTime;
}

model RecurrenceProfileList {
  items: RecurrenceProfile[];
  total: int32;
  page: int32;
  page_size: int32;
}
