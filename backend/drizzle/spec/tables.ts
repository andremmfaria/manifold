import type { TableSpec } from "./types.js";

/**
 * The 10 v0 tables (system-design.md §4), plus the fields Assumptions 7/8
 * of the v0 plan add on top of the literal §4 field lists:
 *  - User.dek_ciphertext / dek_wrap_version (Assumption 8 — per-user DEK envelope)
 *  - InstanceSettings.bootstrapped_at (Assumption 7 — race-safe bootstrap gate)
 *
 * No v1+ table exists here (no Alarm, Notifier, Card, DirectDebit,
 * StandingOrder, AccessGrant, PasskeyCredential, TOTPCredential, MergeSuggestion).
 */
export const tableSpecs: TableSpec[] = [
  {
    name: "user",
    columns: [
      { name: "id", type: "id", primaryKey: true },
      { name: "name", type: "text" },
      { name: "email", type: "text", unique: true, length: 320 },
      { name: "password_hash", type: "text", nullable: true },
      { name: "is_admin", type: "boolean", default: false },
      { name: "is_active", type: "boolean", default: true },
      { name: "dek_ciphertext", type: "text" },
      { name: "dek_wrap_version", type: "integer" },
      { name: "created_at", type: "timestamp" },
    ],
  },
  {
    name: "session",
    columns: [
      { name: "id", type: "id", primaryKey: true },
      { name: "user_id", type: "id", references: { table: "user", column: "id" } },
      { name: "created_at", type: "timestamp" },
      { name: "last_active_at", type: "timestamp" },
      { name: "idle_expires_at", type: "timestamp" },
      { name: "device_label", type: "text", nullable: true },
      { name: "remember_me", type: "boolean", default: false },
      { name: "revoked_at", type: "timestamp", nullable: true },
    ],
    indexes: [{ name: "session_user_id_idx", columns: ["user_id"] }],
  },
  {
    name: "invite",
    columns: [
      { name: "id", type: "id", primaryKey: true },
      { name: "email", type: "text" },
      { name: "token_hash", type: "text", unique: true, length: 255 },
      { name: "invited_by", type: "id", references: { table: "user", column: "id" } },
      { name: "created_at", type: "timestamp" },
      { name: "expires_at", type: "timestamp" },
      { name: "accepted_at", type: "timestamp", nullable: true },
    ],
  },
  {
    name: "connection",
    columns: [
      { name: "id", type: "id", primaryKey: true },
      { name: "user_id", type: "id", references: { table: "user", column: "id" } },
      { name: "provider", type: "text", enumValues: ["json_import", "truelayer"] },
      { name: "display_name", type: "text" },
      {
        name: "status",
        type: "text",
        enumValues: ["connected", "reauth_required", "error", "disconnected"],
      },
      { name: "credentials_ciphertext", type: "text", nullable: true },
      // Bounded (rather than unbounded TEXT) specifically so this column can
      // carry a literal DEFAULT — MySQL <8.0.13 disallows DEFAULT on TEXT/BLOB.
      { name: "consent_scopes_json", type: "text", length: 2000, default: "[]" },
      { name: "created_at", type: "timestamp" },
      { name: "last_sync_at", type: "timestamp", nullable: true },
    ],
    indexes: [{ name: "connection_user_id_idx", columns: ["user_id"] }],
  },
  {
    name: "sync_run",
    columns: [
      { name: "id", type: "id", primaryKey: true },
      { name: "connection_id", type: "id", references: { table: "connection", column: "id" } },
      { name: "started_at", type: "timestamp" },
      { name: "finished_at", type: "timestamp", nullable: true },
      { name: "status", type: "text", enumValues: ["ok", "error"] },
      { name: "records_fetched", type: "integer", default: 0 },
      { name: "error_message", type: "text", nullable: true },
    ],
    indexes: [{ name: "sync_run_connection_id_idx", columns: ["connection_id"] }],
  },
  {
    name: "account",
    columns: [
      { name: "id", type: "id", primaryKey: true },
      { name: "user_id", type: "id", references: { table: "user", column: "id" } },
      { name: "name", type: "text" },
      { name: "type", type: "text", enumValues: ["current", "savings", "credit"] },
      { name: "currency", type: "text" },
      {
        name: "status",
        type: "text",
        enumValues: ["connected", "reauth_required", "error", "disconnected"],
      },
      // User-controlled visibility (Milestone 6 "/accounts/{id} PATCH
      // rename/hide") — never affects sync or data retention.
      { name: "hidden", type: "boolean", default: false },
      { name: "created_at", type: "timestamp" },
    ],
    indexes: [{ name: "account_user_id_idx", columns: ["user_id"] }],
  },
  {
    name: "provider_account_link",
    columns: [
      { name: "id", type: "id", primaryKey: true },
      { name: "account_id", type: "id", references: { table: "account", column: "id" } },
      { name: "connection_id", type: "id", references: { table: "connection", column: "id" } },
      { name: "provider_account_ref", type: "text", length: 255 },
      { name: "masked_identifier", type: "text", nullable: true },
      { name: "first_seen_at", type: "timestamp" },
    ],
    indexes: [
      { name: "pal_account_id_idx", columns: ["account_id"] },
      { name: "pal_connection_id_idx", columns: ["connection_id"] },
    ],
  },
  {
    name: "balance_snapshot",
    columns: [
      { name: "id", type: "id", primaryKey: true },
      { name: "account_id", type: "id", references: { table: "account", column: "id" } },
      { name: "balance_ciphertext", type: "text" },
      { name: "currency", type: "text" },
      { name: "as_of", type: "timestamp" },
      {
        name: "sync_run_id",
        type: "id",
        nullable: true,
        references: { table: "sync_run", column: "id" },
      },
    ],
    indexes: [{ name: "balance_snapshot_account_id_idx", columns: ["account_id"] }],
  },
  {
    name: "transaction",
    columns: [
      { name: "id", type: "id", primaryKey: true },
      { name: "account_id", type: "id", references: { table: "account", column: "id" } },
      { name: "provider_ref", type: "text", length: 255 },
      { name: "posted_at", type: "timestamp" },
      { name: "merchant_ciphertext", type: "text", nullable: true },
      { name: "description_ciphertext", type: "text", nullable: true },
      { name: "amount_ciphertext", type: "text" },
      { name: "currency", type: "text" },
      { name: "category", type: "text", nullable: true },
      { name: "status", type: "text", enumValues: ["PENDING", "SETTLED"] },
      { name: "raw_payload_ciphertext", type: "text", nullable: true },
      { name: "created_at", type: "timestamp" },
    ],
    uniqueConstraints: [
      { name: "transaction_account_id_provider_ref_uq", columns: ["account_id", "provider_ref"] },
    ],
    indexes: [{ name: "transaction_account_id_idx", columns: ["account_id"] }],
  },
  {
    name: "instance_settings",
    columns: [
      // Singleton row — app always reads/writes id = 'singleton'.
      { name: "id", type: "id", primaryKey: true },
      { name: "instance_name", type: "text" },
      { name: "session_idle_timeout_minutes", type: "integer", default: 30 },
      { name: "password_policy_json", type: "text" },
      { name: "provider_credentials_ciphertext", type: "text", nullable: true },
      { name: "bootstrapped_at", type: "timestamp", nullable: true },
      // Instance-wide system DEK (mirrors User.dek_ciphertext/dek_wrap_version,
      // Assumption 8) — provider_credentials is instance-level, not per-user,
      // but §8 still requires it "never stored in plain application config."
      // Generated once at bootstrap, wrapped via the same KeyProvider.
      { name: "dek_ciphertext", type: "text", nullable: true },
      { name: "dek_wrap_version", type: "integer", nullable: true },
    ],
  },
];
