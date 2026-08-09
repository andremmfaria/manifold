# Manifold — System Design (v1)

**Status:** First draft — architecture reference for the from-scratch rebuild
**Date:** 2026-07-05 (revised 2026-07-06: §13 open questions resolved into §5–§9)
**Sources:** `docs/design/design-brief.md`, `docs/design/Manifold.dc.html`, `docs/design/Login.dc.html`, plus the binding authorization, encryption, auth, phasing, and infrastructure decisions listed below.

This document is the canonical architecture reference for rebuilding Manifold. It supersedes any prior implementation. Every feature area below is tagged with the rollout phase (§2) it ships in, so a reader can tell what any given phase excludes.

---

## 1. Overview

### What Manifold is

Manifold is a **self-hosted financial observability platform**: an operations control plane for personal finances, run by a single household or power user on their own infrastructure. It connects to bank accounts through Open Banking providers or file import, normalizes the data into a unified domain model, and lets the owner observe, analyze, and alert on financial events.

> **Manifold monitors finances. It does not balance them.**

The reference mental model is **Grafana or Datadog — for money**, not Mint, YNAB, or a budgeting app. Every screen is a dashboard for a system the user already understands; Manifold's job is to make its state legible, not to tell the user how to spend.

### Goals

- Aggregate balances, transactions, cards, direct debits, and standing orders from multiple providers into one normalized view.
- Detect duplicate/overlapping accounts across providers and let the user merge them.
- Let the user define **Alarms** (rule-based monitors) over that data and be notified when they **FIRE**.
- Give every user full control of their own data, plus the ability to delegate read or read-write access to specific resource groups of their own data to other household members.
- Encrypt sensitive financial fields at rest, with key custody kept outside application config.
- Run entirely on a single self-hosted node via Docker Compose, with SQLite as the zero-dependency default database and PostgreSQL or MariaDB as supported upgrades.

These goals are delivered incrementally — see §2 for the phase breakdown.

### Non-goals

- **No budgeting.** No spending limits, no category budgets, no "you're over budget" messaging. Category is descriptive metadata, never a target.
- **No cloud SaaS hosting.** Manifold is not offered as a hosted multi-tenant product. There is no control plane that spans multiple customer instances.
- **No multi-tenancy.** One deployed instance serves one household/instance of users. There is no tenant/organization boundary above the user level.
- **No native mobile app.** The SPA is responsive but there is no dedicated mobile client.
- **No automated bill pay or funds movement.** Manifold observes; it never initiates a payment on the user's behalf.

### Terminology

Use this vocabulary consistently in code, API naming, and UI copy (carried from the design brief, §1):

| Use this | Not this |
|---|---|
| Connection | Bank / linked account |
| Sync | Import / refresh |
| Alarm | Budget alert / spending warning |
| FIRING | Triggered / breached / exceeded |
| Observability / control plane | Budgeting / dashboard (generic sense) |
| Provider | Bank / institution |
| Admin | Superadmin, Administrator-as-a-role, "delegated Admin" |

---

## 2. Phased rollout

The rebuild ships in four phases. Each phase is independently usable; nothing in a later phase requires reworking an earlier phase's schema or API surface (the one deliberate exception — the canonical-Account/ProviderAccountLink split shipping in v0 to avoid a v3 migration — is called out in §4).

### v0 — walking skeleton (single-user usable)

- Invite-only auth: the **first user to register becomes Admin** (bootstrap); Admin thereafter issues invites (as a shareable link — no SMTP dependency yet, see v1).
- Email + password sign-in. Server-side sessions with idle timeout.
- `is_admin` capability flag; minimal instance settings (instance name, session idle timeout, provider credentials).
- Providers: **JSON import (default) + TrueLayer OAuth**. Connections, sync runs, `REAUTH_REQUIRED` handling.
- Accounts, balance snapshots, transactions, dashboard overview.
- Per-user DEK encryption + `KeyProvider` with the `age-keyfile` backend, from day one — retrofitting field encryption onto an unencrypted schema later is not worth the risk of a partial migration.
- **Redis + BullMQ run the job queue from day one** — sync runs (and, from v1, alarm evaluation and notifier dispatch) are BullMQ jobs. Redis is a required service in the Compose stack, not optional, and it holds only job/queue state (§12).
- Theme: light / dark / system, defaulting to system. **SQLite** as the default database, schema managed by **Drizzle ORM + drizzle-kit** (§12) from the first migration. Docker Compose.
- Authorization: single-user only in practice — the grant-scope resolver exists but has no grants to resolve (§7), so every user only ever sees their own data.

### v1 — observability core

- Alarms: full rule builder (`react-querybuilder`) and state machine (OK/PENDING/FIRING/RESOLVED/MUTED).
- Notifiers: **email + generic webhook**, with `NotificationDelivery` records, retries, and the test-notification path.
- Direct debits, standing orders, and cards screens; basic recurrence detection (confidence tiers: high/estimated/variable).
- Passkeys (WebAuthn) and TOTP + recovery codes as a second factor; session management UI (list/revoke).
- SMTP instance settings, and invites move from shareable-link to **emailed** delivery.
- **PostgreSQL and MariaDB support alongside SQLite** — the same Drizzle schema and generated migrations apply to all three dialects; no dialect-specific schema fork.

### v2 — multi-user household

- Peer data sharing: `AccessGrant` per-resource-group `R`/`RW`, and the grant-scope resolver goes live for real (multiple users, not just the Admin bootstrap user).
- Notifiers gain Slack + Telegram.
- `vault-transit` `KeyProvider` backend, alongside `wrap_version`-based rotation and dual-read.
- Improved recurrence confidence scoring.
- The Sharing screen's inline "invite & set access" affordance becomes relevant here — see §7's note on invite issuance.

### v3 — consolidation & breadth

- Account merging UI + merge suggestions (duplicate-account detection, canonical-account consolidation).
- Additional providers (Plaid, Enable Banking) onboarded through the provider registry established in v0. Enable Banking's restricted mode (own-accounts-only, pre-contract) is the likely path for self-hosters but is unverified; needs a spike before v3 commits to it.
- Multi-currency conversion display (daily ECB-rate-backed, §9 — replacing the absence of cross-currency totals in earlier phases).

---

## 3. Architecture overview

Manifold is a single deployable unit composed of one frontend bundle and one backend codebase that runs three logical roles from the same process image (API, sync/alarm workers can be split into a second container at deploy time — see §12). All background work — sync from v0, and alarm evaluation and notification dispatch from v1 — runs as **BullMQ jobs backed by a required Redis instance**; there is no in-process-only scheduling path. The alarm evaluator and notifier dispatcher are v1 additions; v0 runs the API server, sync workers, and Redis/BullMQ.

```mermaid
%%{init: {"flowchart": {"curve": "linear"}}}%%
flowchart TB
    User([User])

    subgraph Client
        SPA["SPA Frontend<br>React + Vite + TanStack<br>(generated OpenAPI client)"]
    end

    subgraph Server["Manifold API Server"]
        API["API<br>session auth · Admin guard<br>grant-scope resolver · REST"]
        Sync["Sync Workers<br>(v0)"]
        AlarmEval["Alarm Evaluator<br>(v1)"]
        Notify["Notifier Dispatcher<br>(v1 email/webhook,<br>v2 Slack/Telegram)"]
    end

    KP["KeyProvider<br>age-keyfile (v0) | vault-transit (v2)"]
    DB[("Database<br>SQLite (default)<br>PostgreSQL / MariaDB (v1)")]
    Redis[["Redis<br>BullMQ job queue (required)"]]

    User --> SPA
    SPA -->|HTTPS| API
    API --> Sync
    API --> AlarmEval
    API --> Notify
    Sync --> DB
    AlarmEval --> DB
    Notify --> DB
    API --> KP
    Sync --> KP
    Notify --> KP
    API -->|enqueue jobs| Redis
    Sync -->|BullMQ worker| Redis
    AlarmEval -->|BullMQ worker| Redis
    Notify -->|BullMQ worker| Redis
```

### Component responsibilities

| Component | Responsibility | Phase |
|---|---|---|
| **SPA frontend** | Renders the app shell, screens, and modals from `design-brief.md` §6–9. Talks only to the API server through the generated typed client. Never talks to the database, providers, or KeyProvider directly. | v0+ |
| **API server** | Terminates sessions, enforces authorization (Admin gate + grant-scope resolver) on every route, exposes the REST surface generated from the TypeSpec contract, and enqueues background work onto **BullMQ** (sync, alarm evaluation, notification dispatch). | v0+ |
| **Sync workers** | Own the connection lifecycle: OAuth consent handling for TrueLayer, file/URL ingestion for JSON import, normalization, account matching, and balance snapshotting. Run as **BullMQ workers** consuming jobs from Redis. Write `SyncRun` records. | v0 |
| **Alarm evaluator** | Runs the rule engine over the domain model, triggered as a BullMQ job both immediately after a sync completes and via a **BullMQ repeatable job** on a fixed schedule (default: every 15 minutes). Writes `AlarmEvent` rows on every state transition. | v1 |
| **Notifier dispatcher** | Consumes alarm state transitions into `FIRING` and delivers to configured notifiers via BullMQ jobs, recording `NotificationDelivery` rows and relying on **BullMQ's built-in retry/backoff**. Also handles ad hoc "send test notification" requests. | v1 (email, webhook); v2 (Slack, Telegram) |
| **KeyProvider** | Pluggable interface that unwraps per-user DEKs on demand. `age-keyfile` from v0; `vault-transit` added in v2. See §8. | v0+ |
| **Database** | SQLite file by default from v0; PostgreSQL and MariaDB supported from v1, via one Drizzle schema compiled to all three dialects (§12). Holds all domain data, with sensitive fields stored as ciphertext (§8) from v0. | v0+ |
| **Redis** | **Required from v0.** Runs BullMQ, the job queue for every background job in the system: sync runs, and from v1 alarm evaluation and notifier dispatch (with retries/backoff), plus repeatable jobs for scheduled work. Holds only job/queue state — no financial data ever lives here (§12 Backups). | v0+ |

### Repository layout

Manifold is a **monorepo** built with **npm workspaces**, orchestrated by **Turborepo**:

```
manifold/
├── api/                    # TypeSpec contract package
│   ├── main.tsp
│   └── tspconfig.yaml      # compiles → openapi.json + generated typed client
├── backend/                # Node.js + TypeScript API server, workers
│   ├── src/
│   └── drizzle/            # schema.ts + generated SQL migrations (§12)
├── frontend/                # React + Vite SPA
│   └── src/
├── docs/
│   ├── design/
│   └── system-design.md
├── package.json             # npm workspaces root
└── turbo.json                # Turborepo pipeline
```

Build graph: `api` is the source of truth for the wire contract. Its build step (`tsp compile`) generates `openapi.json` and a typed TypeScript client. Both `backend` (server-side request/response types) and `frontend` (the TanStack Query client) declare a workspace dependency on `api`'s generated output — neither hand-writes API types. `turbo.json` expresses this as `backend#build` and `frontend#build` depending on `api#generate`, so `turbo run build` always regenerates the contract before compiling either consumer, and Turborepo's cache skips regeneration when the `.tsp` sources are unchanged.

---

## 4. Domain model

Field lists below are derived directly from what the screens and mocks display, plus the fields the binding decisions require (encryption metadata, grant levels, the Admin flag). Types are illustrative, not a schema DDL — the schema itself is defined once in Drizzle ORM (`backend/drizzle/schema.ts`) and must produce correct DDL and migrations on SQLite, PostgreSQL, and MariaDB alike (§12). Every entity is tagged with the phase it's introduced in; entities present from v0 are built with their eventual v1–v3 fields already in mind so no later phase requires a breaking migration (the Account/ProviderAccountLink split below is the clearest example of this).

### Entity relationships

```mermaid
erDiagram
    User ||--o{ Session : ""
    User ||--o{ PasskeyCredential : ""
    User ||--o| TOTPCredential : ""
    User ||--o{ Invite : "invited_by"
    User ||--o{ AccessGrant : "grantor"
    User ||--o{ AccessGrant : "grantee"
    User ||--o{ Connection : "owner"
    User ||--o{ Account : "owner"
    User ||--o{ Alarm : "owner"
    User ||--o{ Notifier : "owner"

    Connection ||--o{ SyncRun : ""
    Connection ||--o{ ProviderAccountLink : ""
    Account ||--o{ ProviderAccountLink : ""
    Account ||--o{ BalanceSnapshot : ""
    Account ||--o{ Transaction : ""
    Account ||--o{ Card : ""
    Account ||--o{ DirectDebit : ""
    Account ||--o{ StandingOrder : ""
    Account }o--o{ MergeSuggestion : "a / b (v3)"

    Alarm ||--o{ AlarmEvent : ""
    Notifier ||--o{ NotificationDelivery : ""
    AlarmEvent |o--o{ NotificationDelivery : ""

    InstanceSettings
```

### Cross-dialect storage

Encrypted fields (every `*_ciphertext` column) and JSON-shaped columns (`Alarm.rule`, `InstanceSettings.password_policy`, `InstanceSettings.provider_credentials`) are stored as `TEXT`/`BLOB` with application-level (de)serialization, not a native JSON column type — this **must work across sqlite/postgres/mariadb** without depending on any one dialect's JSON functions or binary type quirks. Drizzle's schema definitions use its dialect-neutral column helpers for these fields specifically so the same `schema.ts` compiles correctly on all three targets.

### User — v0

| Field | Notes |
|---|---|
| `id` | |
| `name`, `email` | Email is the login identifier. |
| `password_hash` | Nullable — a user may be passkey-only (passkeys ship v1). |
| `is_admin` | Additive capability flag. See §7. The first registered user is bootstrapped as Admin. |
| `is_active` | Deactivated users cannot sign in; grants they hold are inert but not deleted. |
| `created_at` | |

### Session — v0 (core); session management UI — v1

Server-side session record (not a JWT). One row per signed-in device/browser.

| Field | Notes |
|---|---|
| `id`, `user_id` | |
| `created_at`, `last_active_at` | `last_active_at` drives idle timeout. |
| `idle_expires_at` | Recomputed on each authenticated request. |
| `device_label` | Parsed user agent, e.g. "MacBook Pro · Chrome". Surfaced in the Settings → Sessions list UI (v1); the underlying field exists from v0. |
| `remember_me` | If true, session survives browser close via a long-lived device token; idle timeout still applies. |
| `revoked_at` | Set by explicit revoke action or password change. The revoke *endpoint* exists from v0 (needed for password-change invalidation); the self-service session-list/revoke *screen* ships v1. |

### PasskeyCredential / TOTPCredential — v1

| Entity | Field | Notes |
|---|---|---|
| PasskeyCredential | `id`, `user_id`, `credential_id`, `public_key`, `sign_count`, `device_label`, `created_at`, `last_used_at` | WebAuthn credential. Device label shown in Settings → Security (e.g. "MacBook Pro · Touch ID"). |
| TOTPCredential | `id`, `user_id`, `secret_ciphertext`, `enabled_at`, `recovery_codes_hashed[]` | One per user; recovery codes are single-use, stored hashed — 10 codes, policy in §6. |

### Invite — v0 (link-based); emailed delivery — v1

| Field | Notes |
|---|---|
| `id`, `email` | |
| `token_hash` | Never stored plaintext. In v0 the Admin copies/shares the invite link manually (no SMTP dependency); in v1 the same token is delivered by email once SMTP settings exist. |
| `invited_by` | User id; must have `is_admin = true`. Invite creation is an instance-level management action, not a per-user one — see §7 for why the Sharing screen's own "invite & set access" box is a separate, v2 concern. |
| `created_at`, `expires_at`, `accepted_at` | |

### AccessGrant — v2

One row per (grantor, grantee, resource_group), expressing what the grantee may do with the grantor's own data. This table has no rows before v2; until then the grant-scope resolver (§7) always returns "owner only."

| Field | Notes |
|---|---|
| `id` | |
| `grantor_id` | The data owner. |
| `grantee_id` | The person being granted access. |
| `resource_group` | One of the groups in §7. |
| `level` | `R` or `RW`. Absence of a row = no access. |
| `confirmed_destructive` | Set when `identities` is granted at `RW` — the grantee's UI made the user acknowledge that merges are destructive. Moot until v3, when the `identities` group's underlying feature (merge) exists. |
| `created_at`, `updated_at` | |

### Connection — v0 (JSON import, TrueLayer); registry extended — v3

| Field | Notes |
|---|---|
| `id`, `user_id` (owner) | |
| `provider` | `json_import` (default) \| `truelayer` at v0. `plaid` \| `enablebanking` added in v3 via the same registry — no schema change needed, just new registry entries. |
| `display_name` | User-supplied for JSON imports (e.g. "Wise EUR"); provider name for OAuth connections. |
| `status` | `connected` \| `reauth_required` \| `error` \| `disconnected`. |
| `credentials_ciphertext` | OAuth tokens / import auth (basic/bearer), field-encrypted (§8). |
| `consent_scopes` | What was authorized, shown in Connection Detail. |
| `created_at`, `last_sync_at` | |

> **Provider scope note:** v0 ships exactly two providers — `json_import` (the default, zero-external-dependency path) and `truelayer` (OAuth). The interactive mock's Connections screen and Settings → Providers tab list additional providers; the actual v3 registry target is `plaid` \| `enablebanking`. Enable Banking (enablebanking.com, FIN-FSA-licensed AISP, 2,611 banks across 30 EEA+UK countries) fills the EEA slot; its restricted mode (own-accounts-only, pre-contract) is the plausible self-hoster path but is unverified; spike before v3 commits to it. Build the provider abstraction as a registry/plugin shape from v0 so v3 is additive.

### SyncRun — v0

| Field | Notes |
|---|---|
| `id`, `connection_id` | |
| `started_at`, `finished_at` | |
| `status` | `ok` \| `error`. |
| `records_fetched` | Integer, shown in the sync run log. |
| `error_message` | Nullable. |

### Account (canonical) / ProviderAccountLink — v0 schema; MergeSuggestion + merge UI — v3

Manifold separates the **canonical account** the user reasons about from the **provider-account link(s)** that feed it, so that merging two provider accounts into one canonical account is a metadata operation, not a data-migration. **This split ships in the v0 schema even though the merge feature itself is v3**, specifically so that v3 needs no migration — every account, from day one, is a canonical `Account` with exactly one `ProviderAccountLink` until the day it has two.

| Entity | Phase | Field | Notes |
|---|---|---|---|
| Account | v0 | `id`, `user_id` (owner), `name`, `type`, `currency`, `status`, `created_at` | `type` ∈ `current`, `savings`, `credit`. `status` mirrors the account's connection health (`connected`/`reauth_required`/`error`). Balance is derived, not stored directly on this row — see Balance snapshot. |
| ProviderAccountLink | v0 | `id`, `account_id`, `connection_id`, `provider_account_ref`, `masked_identifier`, `first_seen_at` | `masked_identifier` is the sort-code/last-4 shown in the merge modal. A merged canonical account has ≥2 links once v3 merge ships. |
| MergeSuggestion | v3 | `id`, `account_a_id`, `account_b_id`, `reason`, `detected_at`, `resolved_at` | `reason` is a human-readable heuristic match, e.g. "Shared sort code · overlapping payees" or "Same provider login · different currency wallets." |

### Balance snapshot — v0

| Field | Notes |
|---|---|
| `id`, `account_id` | |
| `balance`, `currency` | |
| `as_of` | Timestamp the balance is true as of. |
| `sync_run_id` | Nullable — manual/import-derived snapshots have no sync run. |

### Transaction — v0

| Field | Notes |
|---|---|
| `id`, `account_id` | |
| `provider_ref` | Idempotency key for re-sync. |
| `posted_at` | |
| `merchant` / `description` | Encrypted (§8). |
| `amount`, `currency` | Encrypted (§8). Positive = credit, negative = debit, matching the brief's teal/red convention. |
| `category` | Best-effort classification surfaced in the Transactions table and the dashboard's "spending by category" widget. Not used for budgeting — descriptive only. |
| `status` | `PENDING` \| `SETTLED`. |
| `raw_payload_ciphertext` | Original provider payload, kept for the transaction detail slide-over's "raw provider data" view. |
| `created_at` | |

### Card — v1

| Field | Notes |
|---|---|
| `id`, `account_id` | |
| `name`, `masked_number` | Never store/display a full PAN. |
| `type` | `debit` \| `credit`. |
| `status` | `active` \| `frozen`. |

### DirectDebit (detected recurrence) — v1 (basic); scoring improvements — v2

| Field | Notes |
|---|---|
| `id`, `account_id` | |
| `merchant` | Encrypted (§8) — provider-derived counterparty. |
| `typical_amount`, `currency` | `typical_amount` encrypted (§8); `currency` plaintext (filterable enum). |
| `frequency` | e.g. `Monthly`. |
| `confidence` | `high` \| `estimated` \| `variable` — metadata badges, deliberately not teal/red (they are not errors). Basic scoring in v1; refined confidence scoring in v2. |
| `next_predicted_date` | |
| `last_detected_at` | |

### StandingOrder — v1

| Field | Notes |
|---|---|
| `id`, `account_id` | |
| `reference` | Encrypted (§8) — free text naming counterparty/purpose, e.g. "Rent — Rivera Lettings". |
| `amount`, `currency` | `amount` encrypted (§8); always an outflow, shown in destructive color per the brief. `currency` plaintext. |
| `frequency`, `next_due_date` | |

### Alarm — v1

| Field | Notes |
|---|---|
| `id`, `user_id` (owner) | |
| `name` | |
| `rule` | Condition tree (AND/OR/NOT groups), authored via `react-querybuilder`, stored as JSON. Fields available: account balance, transaction amount, transaction merchant/description, transaction date, currency, connection status, balance delta over a window. |
| `state` | `OK` \| `PENDING` \| `FIRING` \| `RESOLVED` \| `MUTED`. See §10 for the state machine. |
| `last_evaluated_at`, `last_value` | The value that drove the last evaluation, shown in the Alarm Detail header. |
| `muted_at` | Nullable; a muted alarm still evaluates, it just does not notify. |
| `created_at`, `updated_at` | |

### AlarmEvent — v1

| Field | Notes |
|---|---|
| `id`, `alarm_id` | |
| `from_state`, `to_state` | |
| `evaluated_value` | e.g. "−£1,204.55" or "REAUTH_REQUIRED". |
| `occurred_at` | Powers the Alarm Detail firing-history timeline. |

### Notifier — v1 (email, generic webhook); v2 (Slack, Telegram)

| Field | Notes |
|---|---|
| `id`, `user_id` (owner) | |
| `type` | `email` \| `generic_webhook` at v1. `slack_webhook` \| `telegram_bot` added at v2. |
| `config_ciphertext` | Target address/URL/token, encrypted (§8). |
| `enabled` | |
| `created_at` | |

### NotificationDelivery — v1

| Field | Notes |
|---|---|
| `id`, `notifier_id` | |
| `alarm_event_id` | Nullable — test sends have no alarm event. |
| `status` | `pending` \| `sent` \| `failed`. |
| `attempt_count`, `last_attempted_at` | Drives retry logic (§10). |
| `error_message` | |

### InstanceSettings — v0 (minimal); SMTP — v1

Singleton row, Admin-managed.

| Field | Phase | Notes |
|---|---|---|
| `instance_name` | v0 | e.g. "Rivera Household", shown on the login screen. |
| `session_idle_timeout_minutes` | v0 | Drives the idle-warning modal. |
| `provider_credentials` | v0 | Per-provider OAuth client id/secret (TrueLayer at v0), ciphertext, never exposed to non-Admin users. Extended with Plaid/Enable Banking credential slots in v3. |
| `password_policy` | v0 | JSON: min length, complexity rules. |
| `smtp_host`, `smtp_port`, `smtp_user`, `smtp_pass_ciphertext`, `smtp_from` | v1 | Enables emailed invites and any future transactional email. |

---

## 5. API design

The API contract is defined **TypeSpec-first**: `.tsp` files (in the `api/` package, §3) describe every resource, generating both the OpenAPI document and a typed TypeScript client consumed by the SPA. No hand-written OpenAPI, no hand-maintained client types.

### Resource layout

REST resources mirror the sidebar navigation and settings tabs. Grouped here by the phase each resource ships in:

```
# v0
/auth/login                      POST   email+password
/auth/logout                     POST
/auth/invites                    POST        (admin-only; returns a shareable link in v0)
/auth/invites/{token}/accept     POST        (registration)

/me                              GET/PATCH   profile, preferences
/me/sessions/{id}                DELETE      revoke (endpoint only; list UI is v1)

/accounts                        GET
/accounts/{id}                   GET/PATCH
/accounts/{id}/balances          GET

/transactions                    GET   (filterable: date range, currency, account, status, q)
/transactions/{id}                GET

/connections                     GET/POST     (provider: json_import | truelayer)
/connections/{id}                GET/DELETE
/connections/{id}/sync-now       POST
/connections/{id}/reauthorize     POST
/connections/{id}/sync-runs       GET

/settings/users                  GET/POST      (admin-only)
/settings/users/{id}             PATCH/DELETE  (admin-only)
/settings/security-policy        GET/PATCH     (admin-only)
/settings/providers              GET/PATCH     (admin-only)
/settings/instance               GET/PATCH     (admin-only; GET also used by the unauthenticated login screen)

# v1
/auth/passkey/*                  WebAuthn ceremony endpoints
/auth/totp/verify                POST
/me/sessions                     GET           list active sessions
/me/passkeys                     GET/POST/DELETE
/me/totp                         POST/DELETE

/cards                           GET/PATCH   (freeze/unfreeze)
/direct-debits                   GET
/standing-orders                 GET

/alarms                          GET/POST
/alarms/{id}                     GET/PATCH/DELETE
/alarms/{id}/events              GET
/alarms/{id}/mute                POST/DELETE

/notifiers                       GET/POST
/notifiers/{id}                  GET/PATCH/DELETE
/notifiers/{id}/test              POST

/settings/smtp                   GET/PATCH     (admin-only)
/settings/jobs                   GET, POST {id}/run   (admin-only)
/settings/audit-log               GET                 (admin-only)

# v2
/me/grants                       GET/PUT       grants I've given, per grantee/resource_group
/me/shared-with-me               GET           grants others have given me
/settings/users/invite-collaborator  POST      (admin-only; invite + pre-seeded grants — see §7)
/me/sharing-requests             POST          non-Admin "invite & set access" → queued Admin approval (§7)

# v3
/accounts/merge-suggestions      GET
/accounts/merge                  POST
```

### Middleware chain

Every request passes through, in order:

1. **Session middleware** (v0) — resolves the session cookie/device token to a `User`, rejects if missing/expired/revoked, refreshes `last_active_at` and `idle_expires_at`.
2. **Admin guard** (`require_admin`, v0) — applied only to `/settings/*` routes (except `/settings/instance` `GET`, which is needed to render the login-screen instance name). Returns 403 for non-Admins.
3. **Grant-scope resolver** (v0 code path, meaningful from v2) — applied to every data route (`/accounts`, `/transactions`, `/connections`, `/alarms`, `/notifiers`, `/cards`, `/direct-debits`, `/standing-orders`). Resolves, for the current user, the union of `{ own data } ∪ { data owned by anyone who has granted this user a level on the relevant resource_group }`, and filters/authorizes reads and writes against it. **Before v2, `AccessGrant` has no rows, so this always resolves to "own data only."** See §7 for the resolver algorithm.

There is a single implementation of the grant-scope resolver, shared by every data route — no per-route bespoke authorization logic. Building it this way from v0, even though it degrades to a no-op, avoids retrofitting authorization into every route handler when v2 lands.

---

## 6. AuthN & sessions

### Registration — v0 bootstrap; v1 emailed invites

Manifold is **invite-only**. There is no public sign-up. The **first user to register on a fresh instance is automatically granted `is_admin = true`** (bootstrap). From then on, only an Admin can create an invite (email address); in v0 this returns a shareable link the Admin sends manually (no SMTP dependency); from v1, the same invite is delivered by email once SMTP settings are configured. Either way, the invitee follows the link to `/auth/invites/{token}/accept`, sets a password (and, from v1, may register a passkey instead), and is signed in. The login screen's copy — "New here? Ask an administrator for an invite." — matches this flow.

### Sign-in

- **Email + password** (v0). Standard form; "Forgot password?" triggers a reset (email-based from v1; pre-v1, treat as an Admin-assisted reset given SMTP isn't configured yet).
- **Passkey (WebAuthn)** (v1). Presented as a peer option ("Sign in with a passkey") below the password form, not gated behind the password flow. Passkey is the **encouraged default** once available — onboarding should prompt for passkey registration alongside a password.

Both paths converge on the same session-creation step.

### Second factor — v1

- **TOTP** (authenticator app) is available as an opt-in second factor on top of password sign-in, toggled from Settings → Security.
- **Recovery codes**: **10 codes** issued when TOTP is enabled, each 10 characters of Crockford base32 (no ambiguous characters), displayed as `xxxxx-xxxxx`. Single-use, stored hashed (`recovery_codes_hashed[]`), consumed on use. Shown **once, in full, at enable time** (with copy and download-as-text actions, the latter carrying an insecure-storage warning); never re-displayable afterwards.
- **Regeneration** invalidates all prior codes and issues a fresh 10 as an atomic swap; it requires re-authentication (password or passkey) within the session. Settings → Security shows a warning banner at **≤3 unused codes** (also surfaced on the next sign-in after crossing the threshold), and consuming the last code forces a regenerate prompt.
- Pre-v1 there is no SMTP, so a user who loses both their authenticator and their recovery codes falls back to an Admin-assisted reset — the same story as pre-v1 password reset above.
- Passkey sign-in does not additionally require TOTP (the passkey ceremony is itself a strong second factor).

### Sessions

- Sessions are **server-side records**, not stateless JWTs (v0) — this is required for the idle-timeout policy and the session list/revoke UI to work correctly (a revoked session must stop working immediately).
- **Idle timeout** (v0): configurable instance-wide (`InstanceSettings.session_idle_timeout_minutes`, Settings → Security policy, Admin-only). Approaching the threshold triggers the idle-warning modal ("Continue session" / "Log out") described in `design-brief.md` §6.
- **Remember me** (v0) ("Keep me signed in on this device", checked by default per the login mock) issues a longer-lived device-bound session that still expires on idle timeout, just with a longer absolute ceiling.
- **Session management UI** (v1) (Settings → Security / Sessions) lists device, location (best-effort, from IP), and last-active time for every active session, with a per-session "Revoke" action and the current session flagged. The revoke endpoint itself exists from v0 for internal use (e.g. invalidating other sessions on password change); the self-service screen is v1.

---

## 7. Authorization

### One user type

There are no roles. Every user has full, unconditional read-write access to their own data — accounts they own, transactions on those accounts, alarms they created, notifiers they configured, and so on. This is not something any grant or flag can take away.

### Admin: an additive flag, not an identity

`is_admin` is a boolean on an ordinary `User` row (v0). It unlocks **instance-level management** surfaces only:

- Settings → Users (invite, deactivate, grant/revoke the Admin flag itself) — v0
- Settings → Security policy (session idle timeout, password policy) — v0
- Settings → Providers (instance-wide OAuth client credentials) — v0
- Settings → Email / SMTP — v1
- Settings → Jobs (trigger background jobs instance-wide) — v1
- Settings → Audit log — v1

It grants **zero** access to any other user's financial data. An Admin who wants to see another household member's transactions still needs an explicit `AccessGrant` from that member (v2), exactly like anyone else. At least one Admin must always exist on an instance (enforced at the "remove last Admin" edge case).

> This is a deliberate departure from `design-brief.md`, which still describes a four-role model (Superadmin / Admin / User / Viewer) in its Target Users section and its Settings screen notes (role badges, "delegated Admin"). **That section of the brief is superseded.** Read every mention of "role" in the brief as "the `is_admin` flag plus per-resource-group grants (v2)," not as a role hierarchy. There is one user type, one additive flag named **Admin**, and grants. (Earlier drafts of this document called the flag "superadmin"/`is_superadmin`; that naming is retired in favor of `is_admin`/Admin throughout the API, middleware, and UI.)

### Peer delegation — v2

Any user can grant another user a level of access to a specific **resource group** of their own data. A grant is a row of `(grantor, grantee, resource_group, level)`; `level` is `R` or `RW`; absence of a row means no access. **This capability does not exist before v2** — see §5's note that the grant-scope resolver resolves to owner-only until then.

Resource groups (reconciling the decision's four-group sketch with what the screens actually expose — the finer list below is what ships in v2, with the phase each underlying feature becomes real):

| Resource group | `R` grants | `RW` additionally grants | Feature phase |
|---|---|---|---|
| Accounts & balances | See accounts, balances, currency-converted totals | Rename, hide/archive accounts | v0 data, v2 grant |
| Transactions | View transaction history and detail | Edit category/notes, split, reconcile | v0 data, v2 grant |
| Cards | See cards, masked numbers, status | Freeze/unfreeze, edit card metadata | v1 data, v2 grant |
| Connections | See connection list and sync status | Add/remove/re-authorize connections (writes provider credentials — re-authorization still requires the *owner's* explicit consent even when a grantee triggers it) | v0 data, v2 grant |
| Direct debits & standing orders | View detected/scheduled recurring payments | Edit/confirm patterns, dismiss | v1 data, v2 grant |
| Recurrence profiles | View predictions | Adjust/override predictions | v1 data, v2 grant |
| Alarms | View rules and firing state | Create/edit/delete/mute alarms | v1 data, v2 grant |
| Notifiers & deliveries | See channels and delivery log | Add/edit/remove channels, send test notification | v1 data, v2 grant |
| Identities (merge/dedup) | See duplicate-account suggestions | Merge/unmerge accounts — **destructive**; the grantee's client must obtain an explicit acknowledgement before the first merge under a newly-granted `RW`, and the grant row must record `confirmed_destructive = true` | v3 data, v2 grant mechanism (inert until v3 ships merge) |
| Dashboard & events | Read aggregate/overview view, activity feed | — (read-only group; there is no write action here) | v0 data, v2 grant |
| Sync | See sync history | Trigger sync-now / sync-all | v0 data, v2 grant |

This list is a superset of the decision's original sketch (`accounts+balances, transactions, connections, alarms, notifiers, cards, recurring-payments`): "recurring-payments" is split into `Direct debits & standing orders` and `Recurrence profiles` to match the separate screens, and `Identities`, `Dashboard`, and `Sync` are added because they are distinct grantable surfaces in the mock. Treat this table, not the original four-item sketch, as the resource-group enumeration to implement in v2.

### Enforcement

Every read or write path — API route or background job acting on a user's behalf — resolves access through a single **accessible-scope resolver**: given `(actor, resource_group, action)`, it returns the set of owner `user_id`s the actor may act on for that resource group (always including the actor's own `user_id`), and the maximum level (`R`/`RW`) for each. Route handlers never check grants ad hoc; they call the resolver and filter/authorize against its result. Before v2 this resolver has no `AccessGrant` rows to consult and always returns "self only" — the code path exists from v0 so v2 is additive, not a rewrite.

### Single-tenant, single-household instance

There is no tenant or organization boundary above the user level. An account's "owner" (e.g. "Sam" on the Accounts screen) is **display metadata**, not an access principal — access is determined purely by `user_id` ownership plus `AccessGrant` rows (v2). One Manifold instance serves one household.

### Invite issuance stays instance-level

Invite creation is an Admin-only, instance-level management action (§6) — it is not something an ordinary user does from their own Sharing settings. The interactive mock's Sharing screen shows an inline "invite & set access" box that lets a user type an email and immediately invite + grant access in one step; that affordance is **out of scope until v2**, when peer sharing exists at all.

**Decided (v2 shape):** a new, narrower endpoint — `POST /settings/users/invite-collaborator` with payload `{ email, resource_grants: [{ resource_group, level }] }` — still gated by `require_admin`, exactly like `/settings/users` `POST`. It creates the `Invite` row and stages the requested grants as **pending intent stored on the `Invite` row itself** (the invitee has no `User` row yet); on accept, each staged grant is materialized as an `AccessGrant` with **`grantor_id` fixed to the inviting Admin's own `user_id`** — the endpoint cannot pre-seed grants over anyone else's data, so it cannot forge cross-user access. Owners other than the inviter grant access themselves, post-accept, through the normal `/me/grants` path.

This stays one code path, one gate: exactly one endpoint family mints `Invite` rows, and every member of it carries `require_admin`. The Sharing screen's inline box calls `invite-collaborator` when the current user is an Admin; for a non-Admin it instead submits a **request-to-Admin** (`POST /me/sharing-requests`, a queued approval an Admin acts on) — it is never wired through to live invite creation, enforced server-side, so no second ungated invite path can appear.

---

## 8. Encryption & key management

*Ships in full at v0 — this is not phased in gradually. See §2: retrofitting field-level encryption onto a live, unencrypted schema is riskier than building it in from the first commit.*

### Model

Each user has a per-user **Data Encryption Key (DEK)**. Sensitive financial fields are encrypted field-by-field with AES-GCM using the owning user's DEK before being written to the database.

**Deciding principle:** a field is encrypted **iff it is a provider-sourced financial fact or a secret/credential**; it stays plaintext **iff it is a user-chosen structural label, or an enum/id needed for indexing, filtering, or sorting**. Derived tables inherit the encryption of their source fields — a recurrence row derived from encrypted transactions must not leak those values back into plaintext.

Encrypted fields (definitive list):

- `Transaction.merchant` / `description`, `amount`, `raw_payload_ciphertext` — v0
- `BalanceSnapshot.balance` (where stored independently of the transaction stream) — v0
- `Connection.credentials_ciphertext` (OAuth tokens, import auth secrets) — v0
- `DirectDebit.merchant`, `DirectDebit.typical_amount` — v1 (derived from encrypted transactions)
- `StandingOrder.reference`, `StandingOrder.amount` — v1 (`reference` is free text naming counterparty/purpose — the most identifying field in the app)
- `Notifier.config_ciphertext` (webhook URLs, bot tokens, email targets) — v1
- `TOTPCredential.secret_ciphertext` — v1
- `InstanceSettings.smtp_pass_ciphertext` (v1) and `InstanceSettings.provider_credentials` (v0; instance-level, not per-user, but still never stored in plain application config)

Explicitly plaintext (audited rulings): `Account.name`, `Card.name`, `Connection.display_name` (user-chosen labels, needed for list/sort); `Card.masked_number` and `ProviderAccountLink.masked_identifier` (masked by design); `Session.device_label` and `PasskeyCredential.device_label` (parsed UA, non-financial); `Transaction.category` (descriptive enum powering the dashboard widget and table filter); ids, timestamps, alarm rule trees, state enums.

Two consequences to build for: encrypted amount columns cannot be SQL-sorted or range-filtered — sort/filter client-side after decrypt (per-user volumes are small); and recurrence-detection clustering over encrypted `merchant` runs inside the sync worker, where the owner's DEK is already unwrapped (§9), never as SQL grouping.

All ciphertext columns are stored as `TEXT`/`BLOB` per §4's cross-dialect storage note — this must work across sqlite/postgres/mariadb identically.

### Key custody

The DEK itself is never stored unencrypted. It is wrapped ("enveloped") by a **Key Encryption Key (KEK)** that lives **outside application configuration**, behind a pluggable `KeyProvider` interface:

```
interface KeyProvider {
  wrapDEK(dek: Buffer): Promise<{ ciphertext: Buffer; wrapVersion: number }>;
  unwrapDEK(ciphertext: Buffer, wrapVersion: number): Promise<Buffer>;
}
```

Two backends:

| Backend | Phase | KEK location | Notes |
|---|---|---|---|
| `age-keyfile` | v0 (default, and only backend through v1) | An `age`-encrypted file supplied to the container as a **Docker secret** | Zero external dependency; matches the SQLite-first, single-node default. |
| `vault-transit` | v2 (opt-in) | HashiCorp Vault's Transit engine | KEK never leaves Vault; adds key rotation and audit logging as a Vault-native capability. |

Every wrapped DEK carries a `wrap_version` from v0, even though rotation and dual-read only become exercised once `vault-transit` lands in v2 — so a KEK rotation (or a backend migration from `age-keyfile` to `vault-transit`) can be rolled out as a dual-read: the API tries the current `wrap_version` first, falls back to reading with the prior version's KEK, and re-wraps to the new version lazily (or via a one-off migration job).

`wrap_version` values are **namespaced per backend** (e.g. `age-keyfile` owns `1xxx`, `vault-transit` owns `2xxx`) so that dispatch from a stored `wrap_version` to the backend that can unwrap it is never ambiguous.

### Backend migration runbook — `age-keyfile` → `vault-transit` (v2)

1. Stand up Vault Transit and create the key. Configure `vault-transit` **alongside** the existing age config: vault becomes the primary (write) backend, age stays as fallback reader. Do not remove the age keyfile.
2. New wraps and re-wraps use the vault backend's `wrap_version` namespace; existing age wraps keep their old versions. `unwrapDEK` dispatches on the stored `wrap_version` to the owning backend.
3. **Lazy re-wrap:** on any successful DEK unwrap via the age fallback, immediately re-wrap under vault and persist the new ciphertext + `wrap_version` — idempotent, transactional per row, so a crash leaves every row readable under exactly one backend.
4. **Migration job:** a one-off BullMQ job walks every wrapped-DEK row and performs the same unwrap → re-wrap, so migration completes without waiting for organic access. On Vault being unreachable the job halts and retries with backoff; no row is ever left half-wrapped.
5. **Verify:** count rows by `wrap_version` — done when zero age-namespace rows remain. Assert a decrypt-roundtrip on a sample before and after.
6. **Retire:** after zero age rows have held for an N-day burn-in, remove the age keyfile from the fallback config.
7. **Rollback:** until the keyfile is retired, rollback = flip the primary back to `age-keyfile` and run the migration job in reverse (vault → age re-wrap). **The age keyfile is the rollback anchor — keep it until the burn-in passes.** During the dual-backend window both the keyfile and Vault access are live-critical; treat that widened blast radius as temporary and bounded by the migration job's runtime.

### Threat-model boundary — read this before assuming more than it says

This scheme provides **at-rest isolation only**. It protects against:

- A raw database dump, backup file, or replica falling into the wrong hands.
- A cloud/VPS provider or curious host-adjacent operator reading the disk or a backup.

It does **not** protect against a malicious actor with **host/process access to the running application**, because:

- The alarm evaluator (v1) must decrypt transaction and balance data to evaluate rules on a schedule, with no user present to authorize the decrypt.
- The notifier dispatcher (v1) must decrypt notifier config (webhook URLs, tokens) to deliver a firing alarm, again with no user present.

Both of those server-side jobs necessarily hold the ability to unwrap any active user's DEK on demand via the KeyProvider. A compromise of the API/worker process itself, or of the KeyProvider's KEK material, defeats this protection. State this plainly to users in documentation and in the Settings → Security copy: encryption-at-rest is a real, meaningful boundary against data-at-rest exposure; it is not a defense against a compromised host.

---

## 9. Sync pipeline

*v0, for both providers listed below.*

### Connection lifecycle

```mermaid
%%{init: {"flowchart": {"curve": "linear"}}}%%
flowchart TD
    Start([Add Connection]) --> P1{Provider?}
    P1 -->|TrueLayer| OAuth["OAuth redirect to<br>provider consent screen"]
    OAuth --> Callback["Callback confirms scopes"]
    P1 -->|JSON import| Upload["Upload file or URL<br>+ auth (none/basic/bearer)"]
    Callback --> Created["Connection created<br>(status: connected)"]
    Upload --> Created
    Created --> Enqueued["SyncRun enqueued"]
    Enqueued --> P2{Provider?}
    P2 -->|TrueLayer| Fetch["Fetch raw records<br>(provider API call)"]
    P2 -->|JSON import| Parse["Parse / validate import"]
    Fetch --> Normalize["Normalize into domain model<br>(Transaction, BalanceSnapshot)"]
    Parse --> Normalize
    Normalize --> Matching["Account matching / merge-suggestion<br>detection (v3)"]
    Matching --> Marked["SyncRun marked ok/error"]
    Marked --> LastSync["Connection.last_sync_at updated"]
    LastSync --> AlarmEval["Alarm evaluator triggered<br>(post-sync, v1)"]
    AlarmEval --> Stop([Done])
```

- **TrueLayer** connections go through OAuth: redirect to provider consent, callback confirms scopes, first sync is queued immediately. If the provider revokes or expires the token, the connection status flips to `reauth_required` and the Connections screen surfaces a destructive "Re-authorize" CTA; from v1, a dedicated Alarm can also watch connection status directly (the mock's "Revolut connection health" alarm: `status != CONNECTED`).
- **JSON import** connections have no OAuth step. The user supplies either a file (Manifold's normalized transaction schema, UTF-8 JSON) or a URL with optional Basic/Bearer auth. Accounts and balances for a JSON-import connection are **derived from the imported transactions**, not fetched separately. This is the default provider in v0 precisely because it has no external dependency.
- Every sync attempt writes a **SyncRun** row (`started_at`, `finished_at`, `status`, `records_fetched`, `error_message`), shown in the per-connection expandable sync-run log on the Connections screen.
- **Account matching / merge-suggestion detection is a v3 feature.** The `ProviderAccountLink` join exists from v0 (§4) so that turning this on in v3 is additive; through v0–v2, each `Connection`'s accounts simply create their own canonical `Account` rows with no duplicate-detection pass.

### Account matching and merge — v3

Account matching runs duplicate-detection heuristics after each sync and produces `MergeSuggestion` rows when it finds candidates such as:

- Two provider-account links sharing a sort code with overlapping payees (e.g. two accounts at the same bank under the same login).
- Two provider-account links under the same provider login but different currency wallets (e.g. a multi-currency Revolut account surfaced as separate EUR/USD accounts).

Suggestions surface as a dismissible bar at the top of `/accounts` ("N accounts may be duplicates — Review"). The merge flow lets the user pick, per candidate pair, which side becomes canonical; merging reassigns the losing side's `ProviderAccountLink` rows onto the surviving `Account` and archives the losing `Account`, preserving all historical transactions and balance history under the canonical account. Merging is exposed to grant-holders only under the `identities` resource group at `RW` (mechanism ships v2, feature ships v3), with the destructive-confirmation requirement from §7.

### Recurrence detection — v1 (algorithm); v2 (scoring)

Runs post-sync inside the sync worker (where the owner's DEK is already unwrapped — `merchant` is ciphertext in the database, §8) and populates `DirectDebit` rows.

- **Clustering:** group same-account transactions by normalized merchant — lowercase, trailing reference IDs and dates stripped. Merchant normalization is the known weak link (provider strings vary); treat the normalizer as a maintained component, not a one-off regex.
- **Minimum evidence:** a cluster becomes a candidate at **≥3 occurrences** — two points draw any line; the third tests it.
- **Period fit:** inter-arrival gaps snap to the nearest canonical period (weekly 7d, fortnightly 14d, monthly 28–31d, quarterly, annual) with a tolerance window scaled to the period: **±2d weekly, ±4d monthly, ±10d annual**.
- **Amount tolerance:** coefficient of variation (stddev/mean) over the cluster's amounts.
- **Tier mapping:**
  - `high` — ≥3 hits, gaps within window, amount CV ≤ 2% (fixed-amount fixed-date: subscriptions, standing orders).
  - `estimated` — ≥3 hits, gaps within window, amount CV 2–15% (predictable cadence, drifting amount).
  - `variable` — ≥3 hits, amount CV > 15%, or gaps fitting the period only at twice the window (utilities).
- `typical_amount` = cluster **median** (robust to a one-off double-charge); `next_predicted_date` = last occurrence + modal period.
- The CV thresholds (2% / 15%) and windows are **seed values, exposed as instance-tunable settings** if the false-tier rate proves high.

**v2 "improved confidence scoring"** concretely means: replace the fixed thresholds with a **recency-weighted score** (exponential decay, so a pattern that stopped four months ago decays out of `high` instead of freezing there), add a **missed-occurrence penalty** (an expected-but-absent hit downgrades the tier), allow **seasonal patterns** (annual/quarterly need only 2 hits once ≥1 year of history exists), and back each badge with a **0–100 numeric score** of which the tier is a bucketing.

### Multi-currency conversion — v3

- **Rate source: Frankfurter** (ECB-backed, keyless, self-hostable). The instance setting is a base URL, defaulting to the public `api.frankfurter.dev`; running the Frankfurter container next to Manifold is the documented opt-in for zero-external-dependency parity with the rest of the stack.
- **Cadence: daily** — one BullMQ repeatable job at ~16:30 CET (after the ECB's ~16:00 publish), caching into an `fx_rate(date, base, quote, rate)` table. Rates are public reference data — plaintext, no encryption. Intraday rates are false precision for an observability tool.
- **Historical charts convert at the rate-at-the-time** — each `BalanceSnapshot` converts at the rate for its `as_of` date, so history is immutable: a chart must not rewrite last year's net worth because a currency moved today. Current totals use the latest cached rate.
- Weekend/holiday `as_of` dates carry forward the last published rate (the ECB does not publish on weekends). `as_of` dates predating the FX table are interpolated from the nearest prior rate and **surfaced as estimated**.
- The ECB set covers ~30 major currencies, no crypto or exotics. A total containing an unconvertible pair is labeled **"partial"** — never silently fabricated.

---

## 10. Alarm engine & notifications

*This entire section is v1*, except where a sub-feature is explicitly marked v2.

### Evaluation triggers

Alarms are evaluated:

1. **Post-sync** — immediately after any SyncRun completes, so a connection failure or a large transaction is reflected without waiting for the next scheduled sweep.
2. **On a fixed schedule** — a BullMQ repeatable job (default: every 15 minutes) re-evaluates every alarm regardless of sync activity, so time-based conditions (e.g. "no salary payment detected in 35 days") still fire.

### State machine

```mermaid
%%{init: {"flowchart": {"curve": "linear"}}}%%
stateDiagram-v2
    [*] --> PENDING : create alarm

    PENDING --> OK : first evaluation, condition not met
    PENDING --> FIRING : first evaluation, condition met

    OK --> OK : evaluated, condition not met
    OK --> FIRING : condition met (notification dispatched)

    FIRING --> RESOLVED : condition no longer met

    RESOLVED --> RESOLVED : evaluated, condition not met
    RESOLVED --> FIRING : condition met again (notification dispatched)

    OK --> MUTED : user mutes
    PENDING --> MUTED : user mutes
    FIRING --> MUTED : user mutes
    RESOLVED --> MUTED : user mutes

    MUTED --> MUTED : still evaluates, never notifies
    MUTED --> OK : user unmutes (no retroactive notify)

    note right of MUTED
        Muted alarms keep evaluating and
        keep writing AlarmEvent rows;
        only notifier dispatch is suppressed.
    end note
```

| State | Meaning |
|---|---|
| `OK` | Rule evaluated, condition not met. |
| `PENDING` | Alarm created, awaiting its first evaluation. |
| `FIRING` | Condition met on the most recent evaluation; a notification dispatch was triggered on the transition into this state. |
| `RESOLVED` | Was `FIRING`; the condition is no longer met. |
| `MUTED` | User has silenced the alarm. It keeps evaluating and keeps writing `AlarmEvent` rows internally, but notifier dispatch is suppressed while muted. Unmuting does not retroactively notify for events missed while muted. |

Every state transition writes an `AlarmEvent` (from_state, to_state, evaluated_value, occurred_at), which is what populates the Alarm Detail firing-history timeline, most-recent first.

### Notification dispatch

- Dispatch is triggered on the **transition into `FIRING`**, not on every evaluation while an alarm remains `FIRING` — an alarm that stays firing across three consecutive 15-minute sweeps sends one notification, not three.
- For each enabled `Notifier` owned by the alarm's owner (or granted `RW`/`R`-visible per the `notifiers` resource group once v2 grants exist — delivery still only goes to the notifier's own owner), a `NotificationDelivery` row is created with `status = pending`, then dispatched as a BullMQ job.
- On delivery failure, `attempt_count` increments and BullMQ retries the job with backoff up to a bounded number of attempts, after which `status = failed` and the failure is visible in the notifier's delivery log.
- **Test notifications** ("Send test notification" on the Notifiers screen) go through the same dispatcher and produce a `NotificationDelivery` row with `alarm_event_id = null`, giving immediate success/fail feedback via toast without needing a real alarm to fire.
- v1 notifier types: **email, generic webhook**. v2 adds **Slack, Telegram**.

### Rule authoring

Rules are authored with `react-querybuilder` as AND/OR/NOT condition trees over fields drawn from the domain model: account balance, transaction amount, transaction merchant/description, transaction date, currency, connection status, and balance delta over a rolling window. The rule tree is persisted as JSON on `Alarm.rule` and re-hydrated into the query builder for editing.

---

## 11. Frontend architecture

### Route map

| Route | Screen | Phase |
|---|---|---|
| `/` | Overview / dashboard | v0 |
| `/accounts` | Accounts list (merge-suggestions bar appears v3) | v0 |
| `/accounts/$id` | Account detail (balance chart, filtered transactions) | v0 |
| `/transactions` | Transaction feed | v0 |
| `/connections` | Connections list | v0 |
| `/connections/$id` | Connection detail (consent, scopes, sync-run log) | v0 |
| `/settings/profile`, `/preferences`, `/notifications`, `/security` (personal) | Personal settings, available to every user | v0 (security tab gains passkeys/TOTP in v1) |
| `/settings/users`, `/security-policy`, `/providers`, `/instance` | Admin-only settings tabs | v0 |
| `/cards` | Cards | v1 |
| `/direct-debits` | Direct debits | v1 |
| `/standing-orders` | Standing orders | v1 |
| `/alarms` | Alarms list | v1 |
| `/alarms/new` | Create alarm (rule builder) | v1 |
| `/notifiers` | Notifiers list | v1 |
| `/settings/email`, `/jobs`, `/audit` | Admin-only settings tabs | v1 |
| `/settings/sharing` | Personal sharing/grants settings | v2 |

Routing uses **TanStack Router**; nav-item visibility for Admin-only settings tabs is derived client-side from `User.is_admin` but enforcement is always server-side (§7) — hiding a nav item is UX, not security. Sidebar/nav items for v1+ routes (Cards, Alarms, Notifiers, Direct Debits, Standing Orders) simply don't exist in the v0 build; they are not present-but-disabled.

### App shell

Per `design-brief.md` §6: a collapsible sidebar (64px collapsed / 256px expanded, collapse state persisted to local storage), a top bar with breadcrumbs on the left and sync-all + theme control + user menu on the right, and a `max-w-7xl` centered content area. At full (v1+) build-out, sidebar items are Lucide icon + label pairs for the nine primary nav routes (Overview, Transactions, Accounts, Cards, Connections, Alarms, Notifiers, Direct Debits, Standing Orders); Settings is a separate item pinned to the sidebar's bottom section, not part of the badge-counted nav list. The Alarms nav item carries a small destructive-colored badge with the count of currently-`FIRING` alarms (v1).

### Data layer

The generated OpenAPI client (from the TypeSpec contract, §5) is the only way the SPA talks to the backend. **TanStack Query** wraps every client call: list views use query keys scoped by filter state (date range, account, status, search text) for correct caching and invalidation; mutations (sync-now, mute alarm, merge accounts, add notifier) invalidate the relevant queries on success and surface errors via Sonner toasts. Tables use **TanStack Table** with column visibility toggles and sortable headers, per the brief's Data Tables conventions. Balance-history and other time-series charts use **Recharts**, wrapped in `ResponsiveContainer`, reading the same oklch chart tokens as the rest of the UI (`--chart-1`…`--chart-5`).

### Theming

All color is defined as oklch CSS custom properties (`design-brief.md` §3), consumed through Tailwind v4's CSS-variable-based theme and shadcn/ui components. Dark mode is a `.dark` class on `<html>`.

**Theme control (v0):** a manual three-way **Light / Dark / System** switcher lives in the top bar, defaulting to **System**. `System` follows the OS `prefers-color-scheme` media query live; `Light`/`Dark` pin the theme regardless of OS setting. The user's choice is persisted (local storage). This resolves the earlier tension between `design-brief.md` §10 (which describes OS-only theming with "no manual toggle") and the interactive app-shell mock (which implements the three-way switcher): the switcher is the shipped behavior, and the brief's "no manual toggle" line is superseded.

---

## 12. Deployment & operations

### Topology

Single-node Docker Compose deployment (v0):

```yaml
services:
  api:
    image: manifold-api
    # runs the API server + BullMQ workers (sync; from v1 also alarm
    # evaluation and notifier dispatch) in-process. Workers can be split into
    # a separate `workers` container at deploy time — same image, different
    # command — without any code change.
    depends_on:
      - redis
    volumes:
      - manifold-data:/data          # SQLite file lives here by default
    secrets:
      - age_keyfile
    environment:
      DATABASE_URL: file:/data/manifold.db
      # swap to postgres://... or mysql://... for PostgreSQL/MariaDB (v1) —
      # same Drizzle schema and migrations apply, see "Migrations" below
      REDIS_URL: redis://redis:6379
      KEY_PROVIDER: age-keyfile
      AGE_KEYFILE_PATH: /run/secrets/age_keyfile

  web:
    image: manifold-web
    # static SPA bundle, served behind a reverse proxy / directly

  redis:
    image: redis:7
    # required from v0 — backs BullMQ, the job queue for every background
    # job (sync, and from v1 alarm evaluation + notifier dispatch). Holds
    # only job/queue state — no financial data lives here, see "Backups".
    volumes:
      - manifold-redis-data:/data

secrets:
  age_keyfile:
    file: ./secrets/manifold.age
```

PostgreSQL and MariaDB (v1) are both supported swaps for the `api` service's `DATABASE_URL`. The schema is defined once, in Drizzle (§4), and compiles to dialect-correct DDL for all three targets, so the v1 addition is configuration, not a schema rewrite.

### Job queue

**Decision:** **BullMQ is the job queue for all background work, from v0.** Sync runs, and from v1 also alarm evaluation and notification dispatch (with retries/backoff), plus repeatable jobs for scheduled work (e.g. the periodic alarm-evaluation sweep, connection sync sweeps), all run as BullMQ jobs. **Redis is a required service in the Compose stack, not optional** — there is no in-process/SQLite-only fallback scheduling path. This trades one additional container for durable job state, built-in retry/backoff semantics, and a single consistent queueing model across every background job in the system, rather than a split between two different mechanisms depending on database choice.

### Secrets

The `age`-encrypted keyfile (§8) is supplied as a Docker secret from v0, never as an environment variable or in `docker-compose.yml` directly. `vault-transit` deployments (v2) instead configure a Vault address + auth method; no KEK material touches the Manifold container in that mode.

### Backups

Because sensitive fields are encrypted at the field level before being written to the database (§8, in place from v0), a raw database file backup or a `pg_dump`/`mysqldump` is safe to store off-host without additional encryption-at-rest tooling — an attacker with only the DB dump cannot read transaction amounts, descriptions, connection credentials, or notifier config without the corresponding DEKs, which in turn requires the KEK. **The age keyfile (or Vault access) must be backed up separately from the database**, following a different retention/access policy — losing it makes the database backup permanently unreadable.

**Redis needs no backup policy of its own.** It holds only in-flight and scheduled job state (BullMQ queues and repeatable-job definitions) — no financial data is ever stored there. Losing the Redis volume loses at most some in-flight job progress, which the next scheduled sweep or a manual re-sync/re-evaluate reproduces. Backups therefore only need to cover the database and the KeyProvider secret.

### Migrations

**Decision:** schema migrations use **Drizzle ORM + drizzle-kit**. Rationale:

- **TypeScript-native schema-as-code** — one `backend/drizzle/schema.ts` describes every table, column, and index; no separate schema DSL to keep in sync with application types.
- **drizzle-kit generates plain SQL migration files** — auditable, diffable, checked into the repo; no hidden runtime schema magic.
- **One toolchain covers all three target dialects** — `sqlite`, `postgres`, and `mysql` (MariaDB is wire-compatible with the `mysql` dialect) are all first-class Drizzle targets, so there is exactly one migration system to operate, not one per database.

Migrations run automatically on backend startup, forward-only, from v0. On PostgreSQL and MariaDB (v1+), the startup migration step takes a database-level advisory lock before applying pending migrations, so multiple backend replicas booting concurrently don't race each other; SQLite deployments are single-node by construction (§2) and skip the lock entirely.

---

## 13. Open questions

**None outstanding.** The six questions previously listed here were resolved on 2026-07-06 and folded into the body of this document:

| Resolved question | Decision (short) | Where |
|---|---|---|
| Recurrence-detection algorithm | ≥3 occurrences, period windows ±2d/±4d/±10d, amount CV tiers ≤2% / 2–15% / >15%, median `typical_amount`; v2 = recency-weighted 0–100 score + missed-occurrence penalty + seasonal patterns | §9 |
| Multi-currency conversion source (v3) | Frankfurter (ECB, keyless, self-hostable), daily cached `fx_rate` table, historical charts convert at rate-at-the-time | §9 |
| Exact encrypted-field list | Principle: encrypt iff provider-sourced financial fact or secret; `DirectDebit.merchant`/`typical_amount` and `StandingOrder.reference`/`amount` added; `Account.name`, `Card.name`, `device_label`s, `category` ruled plaintext | §8 |
| KeyProvider backend migration procedure | Dual-read + lazy re-wrap + sweep job, namespaced `wrap_version`, age keyfile kept as rollback anchor through burn-in | §8 |
| TOTP recovery code count/regeneration (v1) | 10 × 10-char Crockford base32, show-once, regen-invalidates-all (atomic, re-auth required), warn at ≤3 remaining | §6 |
| v2 invite-and-share endpoint shape | New narrower Admin-gated `POST /settings/users/invite-collaborator` with grants staged on the `Invite`, grantor fixed to inviter; non-Admins get a request-to-Admin queue | §7, §5 |
