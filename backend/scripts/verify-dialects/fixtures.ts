/**
 * Shared round-trip fixture values, used identically against all three
 * dialects. Per the reviewer's Milestone-1 advisory: SQLite's dynamic typing
 * can silently accept a value that MySQL/MariaDB would coerce or truncate,
 * so this asserts exact round-trip equality on explicit boundary values per
 * column — not just "insert succeeded, select returned a row."
 */

const MAX_I32 = 2147483647;
const MIN_I32 = -2147483648;

// Multi-byte (emoji + CJK + combining marks) so a byte-vs-character length
// mismatch between dialects (e.g. utf8mb4 column sized in characters) would
// truncate this rather than silently pass.
const UNICODE_STRING = "café 日本語 🎉👍🏽 naïve résumé";

// Exactly at the bounded VARCHAR length declared in the table spec for
// email (320) — the boundary value most likely to reveal an off-by-one or
// a byte/char-length mismatch under multi-byte encodings.
const EMAIL_AT_BOUNDARY = `${"e".repeat(315)}@x.io`; // 320 chars exactly
if (EMAIL_AT_BOUNDARY.length !== 320) {
  throw new Error("fixture bug: EMAIL_AT_BOUNDARY must be exactly 320 chars");
}

const TOKEN_HASH_AT_BOUNDARY = "t".repeat(255);
const PROVIDER_REF_AT_BOUNDARY = "r".repeat(255);

// A "long" ciphertext-shaped payload well under MySQL TEXT's 65535-byte
// ceiling but large enough to catch a hidden truncation regression.
const LONG_CIPHERTEXT = "c".repeat(8000) + UNICODE_STRING;

const ISO_TIMESTAMP = "2026-07-06T12:34:56.789Z";

export const fixtures = {
  user: {
    id: "11111111-1111-1111-1111-111111111111",
    name: UNICODE_STRING,
    email: EMAIL_AT_BOUNDARY,
    password_hash: null as string | null,
    is_admin: true,
    is_active: false,
    dek_ciphertext: LONG_CIPHERTEXT,
    dek_wrap_version: MAX_I32,
    created_at: ISO_TIMESTAMP,
  },
  session: {
    id: "22222222-2222-2222-2222-222222222222",
    user_id: "11111111-1111-1111-1111-111111111111",
    created_at: ISO_TIMESTAMP,
    last_active_at: ISO_TIMESTAMP,
    idle_expires_at: ISO_TIMESTAMP,
    device_label: UNICODE_STRING,
    remember_me: true,
    revoked_at: null as string | null,
  },
  invite: {
    id: "33333333-3333-3333-3333-333333333333",
    email: EMAIL_AT_BOUNDARY,
    token_hash: TOKEN_HASH_AT_BOUNDARY,
    invited_by: "11111111-1111-1111-1111-111111111111",
    created_at: ISO_TIMESTAMP,
    expires_at: ISO_TIMESTAMP,
    accepted_at: null as string | null,
  },
  connection: {
    id: "44444444-4444-4444-4444-444444444444",
    user_id: "11111111-1111-1111-1111-111111111111",
    provider: "json_import",
    display_name: UNICODE_STRING,
    status: "connected",
    credentials_ciphertext: LONG_CIPHERTEXT,
    consent_scopes_json: JSON.stringify(["accounts:read", "transactions:read"]),
    created_at: ISO_TIMESTAMP,
    last_sync_at: null as string | null,
  },
  sync_run: {
    id: "55555555-5555-5555-5555-555555555555",
    connection_id: "44444444-4444-4444-4444-444444444444",
    started_at: ISO_TIMESTAMP,
    finished_at: null as string | null,
    status: "ok",
    records_fetched: 0,
    error_message: null as string | null,
  },
  account: {
    id: "66666666-6666-6666-6666-666666666666",
    user_id: "11111111-1111-1111-1111-111111111111",
    name: UNICODE_STRING,
    type: "current",
    currency: "GBP",
    status: "connected",
    hidden: true,
    created_at: ISO_TIMESTAMP,
  },
  provider_account_link: {
    id: "77777777-7777-7777-7777-777777777777",
    account_id: "66666666-6666-6666-6666-666666666666",
    connection_id: "44444444-4444-4444-4444-444444444444",
    provider_account_ref: PROVIDER_REF_AT_BOUNDARY,
    masked_identifier: "••••1234",
    first_seen_at: ISO_TIMESTAMP,
  },
  balance_snapshot: {
    id: "88888888-8888-8888-8888-888888888888",
    account_id: "66666666-6666-6666-6666-666666666666",
    balance_ciphertext: LONG_CIPHERTEXT,
    currency: "GBP",
    as_of: ISO_TIMESTAMP,
    sync_run_id: "55555555-5555-5555-5555-555555555555",
  },
  transaction: {
    id: "99999999-9999-9999-9999-999999999999",
    account_id: "66666666-6666-6666-6666-666666666666",
    provider_ref: PROVIDER_REF_AT_BOUNDARY,
    posted_at: ISO_TIMESTAMP,
    merchant_ciphertext: LONG_CIPHERTEXT,
    description_ciphertext: UNICODE_STRING,
    amount_ciphertext: LONG_CIPHERTEXT,
    currency: "GBP",
    category: "groceries",
    status: "SETTLED",
    raw_payload_ciphertext: LONG_CIPHERTEXT,
    created_at: ISO_TIMESTAMP,
  },
  instance_settings: {
    id: "singleton",
    instance_name: UNICODE_STRING,
    session_idle_timeout_minutes: MIN_I32,
    password_policy_json: JSON.stringify({ min_length: 12 }),
    provider_credentials_ciphertext: null as string | null,
    bootstrapped_at: null as string | null,
    dek_ciphertext: LONG_CIPHERTEXT,
    dek_wrap_version: MAX_I32,
  },
};

export const BOUNDARY_VALUES = { MAX_I32, MIN_I32, UNICODE_STRING, LONG_CIPHERTEXT };
