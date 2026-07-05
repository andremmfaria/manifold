# Schema baseline: alembic head vs `create_all` (Phase C task 0)

Canonical source: `.plans/redesign/manifold-design-migration.md` §8 Phase C task 0, cross-referenced
against `.plans/redesign/audit/schema-truth.md` and `.plans/redesign/dbharness/schema-diff.md`
(the harness's empirical `alembic upgrade head` vs `Base.metadata.create_all()` diff, re-verified
in this phase by actually building both DBs — see "Re-verification" below).

**Ground truth for this port is alembic head** (all 9 revisions applied — what every live
deployment actually runs), NOT `create_all` (a convenience introspection of the current model
source that silently drops server-side defaults, indexes, and one FK/length that only the
migrations declare). Every MikroORM entity in `src/entities/` is written against alembic head.
`create_all` is not used as a source of truth anywhere in this port.

This is the known, enumerated drift baseline — not a discovery checklist. `scripts/schema-diff.ts`
(task 5) is gated on exactly this document: any semantic difference vs alembic head that is not
listed here (or in the two-item whitelist below) is a build failure.

## DRIFT A — 9 DB-level `server_default`s (alembic head has them; the Python model does not)

The migrations set an explicit SQL-level `DEFAULT`; the current SQLAlchemy models only set an
ORM-level `default=` (client-side only, emits no DDL). Node entities MUST declare each of these as
a real DB-level column default (MikroORM `default:` / `defaultRaw:` mapping to a DDL `DEFAULT`):

| Table.column                                 | Alembic-head DB DEFAULT |
| -------------------------------------------- | ----------------------- |
| `users.is_active`                            | `true`                  |
| `users.must_change_password`                 | `false`                 |
| `accounts.is_active`                         | `true`                  |
| `transactions.is_recurring_candidate`        | `false`                 |
| `transactions.is_cross_connection_duplicate` | `false`                 |
| `notifier_configs.is_enabled`                | `true`                  |
| `alarm_definitions.notify_on_resolve`        | `false`                 |
| `instance_email_settings.is_configured`      | `false`                 |
| `instance_session_settings.idle_ttl_seconds` | `'900'`                 |

## DRIFT B — 2 model-level `server_default`s absent from alembic head (LIVE BUG, deliberately NOT copied)

`email_suppression.created_at` and `email_webhook_events.created_at` both declare
`server_default=func.now()` in the Python model, but the migration that actually created these
tables (`0007_email_subsystem.py`) wrote plain `NOT NULL` with no default. Neither model extends
`TimestampMixin`, and neither of the two call sites that construct these rows
(`api/email_webhooks.py`, `api/email_settings.py`) ever passes `created_at=` explicitly — so an
insert against the real (alembic-head) schema currently raises
`NOT NULL constraint failed: email_suppression.created_at`. Empirically confirmed in
`dbharness/verify_email_suppression_bug.py` (insert fails against alembic-head DB, succeeds
against a `create_all` DB — the bug is invisible to any test suite that provisions via
`create_all`).

**Node entities do NOT reproduce this bug and do NOT copy the model's `server_default=func.now()`**
(that would just swap one divergence for another, and use a dialect-specific `now()`/
`CURRENT_TIMESTAMP` SQL function this codebase otherwise never relies on for timestamps). Instead,
`EmailSuppression`/`EmailWebhookEvent` set `createdAt` at the ORM level on insert — exactly like
every other timestamped entity in this schema (`@Property({ onCreate: () => new Date() })`). This
is a deliberate fix-by-construction of a currently-live production bug, not a parity gap. See
`test/schema/drift-b.test.ts` for the regression test (insert with no explicit `createdAt`
succeeds and is populated).

## DRIFT C — `transactions.recurrence_profile_id` type + FK

Alembic head: `String(36)` NULL + named FK `fk_transactions_recurrence_profile_id_recurrence_profiles`
→ `recurrence_profiles.id` (added in `0003_alarms_notifiers.py`). The Python model
(`transaction.py`) declares this column with no explicit type (`Mapped[str | None]` infers an
unbounded VARCHAR) and no `ForeignKey` — a structural model bug that would likely reject on
MariaDB (unbounded VARCHAR with no length). The Node entity declares `type: 'string', length: 36`
plus the named FK, matching alembic head exactly.

## DRIFT D — `alembic_version`

Alembic's own bookkeeping table (`version_num VARCHAR(32)` PK). Not modeled in Node — it is one of
exactly two `schema-diff.ts` whitelist entries (see task 5 below), not a "missing table" failure.

## 4 named indexes present in alembic head, silently dropped by `create_all`

The migrations create these explicitly (`op.create_index`); the models never set `index=True`, so
introspecting the models loses them. Node entities MUST declare all 4:

- `ix_refresh_tokens_user_id` (`refresh_tokens.user_id`)
- `ix_refresh_tokens_token_hash` (`refresh_tokens.token_hash`) — redundant with the column's own
  UNIQUE constraint, but explicitly named in the migration and must exist as a distinct index.
- `ix_refresh_tokens_expires_at` (`refresh_tokens.expires_at`)
- `ix_account_access_grantee_user_id` (`account_access.grantee_user_id`)

## 3 FKs named in the migrations, unnamed in `create_all`

`Base.metadata` sets no `naming_convention`, so any FK the model doesn't explicitly name comes out
unnamed. Node entities MUST declare all 3 with these exact names:

- `fk_accounts_identity_id` (`accounts.identity_id` → `account_identities.id`)
- `fk_oauth_states_user_id` (`oauth_states.user_id` → `users.id`)
- `fk_transactions_recurrence_profile_id_recurrence_profiles` (DRIFT C, above)

## `schema-diff.ts` whitelist — exactly two entries, no others

1. `alembic_version` (DRIFT D) — alembic bookkeeping table, not a Node entity.
2. `email_suppression.address_hmac` MariaDB-only `VARBINARY(32)` (task 8) — deliberate divergence
   from the Python model's unbounded `LargeBinary`/`BLOB`, since MariaDB does not allow a UNIQUE
   index on an unbounded BLOB without a prefix length. HMAC-SHA256 raw output is exactly 32 bytes,
   so `VARBINARY(32)` is lossless. On PG/SQLite this column stays `BYTEA`/`BLOB` as today.

Any other column/index/FK/constraint/table difference reported by `schema-diff.ts` is a real build
failure, not a pass.

## Re-verification (this phase, all 3 dialects, real alembic head)

Rebuilt fresh alembic-head databases directly from `backend/` (read-only, migrations run
unmodified) via `alembic upgrade head` against:

- SQLite (file DB in scratchpad)
- PostgreSQL 16 (Docker container)
- MariaDB 11 (Docker container)

MariaDB run emitted `WARNI [asyncmy] Specified key was too long; max key length is 3072 bytes`
during `0007_email_subsystem` — this is the harness's predicted `email_suppression.address_hmac`
MariaDB BLOB-unique-index risk (`schema-truth.md` quirk 9) surfacing for real: MariaDB accepts the
migration with a warning (auto-truncating the index prefix) rather than rejecting it outright, but
the resulting index only actually covers a truncated prefix of the HMAC — a silent correctness
risk in the Python schema on MariaDB today. This confirms task 8's decision (declare
`VARBINARY(32)` on the MariaDB Node entity, whitelisted in the diff) is not just defensive but
fixes a real latent bug on that one dialect.

No other schema-application errors occurred on any of the 3 dialects. All 32 tables + FKs +
indexes + CHECK constraints applied cleanly (CHECK constraints are parsed on MariaDB 11, which is
≥ 10.2.1, per `schema-truth.md` quirk 9).
