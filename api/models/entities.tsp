using Http;

namespace Manifold;

/**
 * Wire shapes only — every model below is the plaintext/decrypted
 * representation returned to a client. Ciphertext columns
 * (password_hash, dek_ciphertext, credentials_ciphertext, ...) never
 * appear here (system-design.md §8).
 */

model User {
  id: string;
  name: string;
  email: string;
  is_admin: boolean;
  is_active: boolean;
  created_at: utcDateTime;
}

model Session {
  id: string;
  created_at: utcDateTime;
  last_active_at: utcDateTime;
  idle_expires_at: utcDateTime;
  device_label?: string;
  remember_me: boolean;
}

model Invite {
  id: string;
  email: string;
  invited_by: string;
  created_at: utcDateTime;
  expires_at: utcDateTime;
  accepted_at?: utcDateTime;
  /** Full shareable accept-link, only ever returned once at creation time. */
  accept_url: string;
}

model Connection {
  id: string;
  user_id: string;
  provider: ProviderId;
  display_name: string;
  status: ConnectionStatus;
  consent_scopes: string[];
  created_at: utcDateTime;
  last_sync_at?: utcDateTime;
}

model SyncRun {
  id: string;
  connection_id: string;
  started_at: utcDateTime;
  finished_at?: utcDateTime;
  status: SyncRunStatus;
  records_fetched: int32;
  error_message?: string;
}

model Account {
  id: string;
  user_id: string;
  name: string;
  type: AccountType;
  currency: CurrencyCode;
  status: ConnectionStatus;
  /** User-controlled visibility (Settings §9 "rename/hide") — never affects sync or data retention. */
  hidden: boolean;
  created_at: utcDateTime;
}

model ProviderAccountLink {
  id: string;
  account_id: string;
  connection_id: string;
  provider_account_ref: string;
  masked_identifier?: string;
  first_seen_at: utcDateTime;
}

model BalanceSnapshot {
  id: string;
  account_id: string;
  balance: numeric;
  currency: CurrencyCode;
  as_of: utcDateTime;
  sync_run_id?: string;
}

model Transaction {
  id: string;
  account_id: string;
  provider_ref: string;
  posted_at: utcDateTime;
  merchant?: string;
  description?: string;
  amount: numeric;
  currency: CurrencyCode;
  category?: string;
  status: TransactionStatus;
  created_at: utcDateTime;
}

/** Transaction detail view — adds the decrypted raw provider payload. */
model TransactionDetail extends Transaction {
  raw_payload?: string;
}

/** Public projection — safe to read from the unauthenticated login screen. */
model InstanceSettingsPublic {
  instance_name: string;
  has_admin: boolean;
  /** Drives the client-side idle-warning modal — safe to expose pre-auth
   * (system-design.md §6); not a secret, just a UX timing value. */
  session_idle_timeout_minutes: int32;
}

model PasswordPolicy {
  min_length: int32;
  require_uppercase: boolean;
  require_number: boolean;
  require_symbol: boolean;
}

/** Admin-only view — everything Admin-managed instance config exposes. */
model InstanceSettingsAdmin {
  instance_name: string;
  has_admin: boolean;
  session_idle_timeout_minutes: int32;
  password_policy: PasswordPolicy;
}
