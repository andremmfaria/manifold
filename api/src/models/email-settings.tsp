import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

model EmailSettings {
  provider: string;
  /** Secret keys (api_key, password, secret_access_key, webhook_secret, webhook_signing_key,
   * webhook_token) are masked to `"********"` on read (or `null` if never set) — never the
   * real secret value. */
  config?: Record<unknown>;
  from_address?: string;
  from_name?: string;
  is_configured: boolean;
  created_at?: utcDateTime;
  updated_at?: utcDateTime;
}

/** CONTRACT DECISION (plan §8 Phase D, slice-1 F9): an empty-string value on any secret key
 * (api_key, password, secret_access_key, webhook_secret, webhook_signing_key, webhook_token)
 * means "keep the existing stored secret unchanged" — the FE always resubmits every config
 * key on save and blanks out only the secrets the operator didn't intentionally change. The
 * masked sentinel `"********"` is ALSO treated as keep-existing (round-tripping a masked read
 * back through an update is a no-op, not an attempt to literally store `"********"`). */
model EmailSettingsUpdateRequest {
  provider: string;
  config: Record<unknown>;
  from_address?: string;
  from_name?: string;
}

model EmailSettingsTestRequest {
  to_address: string;
}

model EmailTestResult {
  ok: boolean;
  message_id?: string;
  error?: string;
}

model EmailSuppression {
  id: string;
  /** Hex-encoded HMAC-SHA256 of the normalized address — never the plaintext address. */
  address_hmac: string;
  reason: string;
  source: string;
  created_at: utcDateTime;
}

model EmailSuppressionCreateRequest {
  address: string;
  reason: string = "manual";
}

model EmailSuppressionList {
  items: EmailSuppression[];
  total: int32;
  page: int32;
  page_size: int32;
}
