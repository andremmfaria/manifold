import { randomUUID } from "node:crypto";

import { Migration } from "@mikro-orm/migrations";

/**
 * Phase I.5 (plan §9 item 5, `manifold-rbac-model` memory doc): reshapes the RBAC model from
 * one-flat-role-string to additive-superadmin-flag + per-resource-group R/RW grants.
 *
 * THIS IS THE FIRST GENUINE POST-CUTOVER SCHEMA CHANGE in this migration project (plan §11 risk
 * note) -- unlike every prior phase, this migration is NOT auto-applied anywhere. It must be run
 * deliberately (`npm run migration:up -w backend`), by an operator, ONLY after the Phase H
 * BURN-IN.md checklist has passed. Idempotent: re-running `up()` against an already-migrated DB
 * is a no-op (every step checks for its own prior effect first).
 *
 * Legacy value verification (done before writing this migration, not assumed):
 *  - `User.role` ever took exactly 2 values in the retired Python code -- "regular"/"superadmin"
 *    -- confirmed against `backend-python-legacy/src/manifold/cli.py`'s `click.Choice(["regular",
 *    "superadmin"])`, the only place that constrained it (the DB column itself was an unconstrained
 *    `String(32)`).
 *  - `AccountAccess.role` ever took exactly 2 values in practice -- "viewer"/"editor" -- confirmed
 *    against `frontend/src/routes/settings/access.tsx`'s `ROLE_OPTIONS` (the only UI that ever
 *    wrote this column; the backend itself never validated it, per
 *    `backend-python-legacy/src/manifold/domain/ownership.py::get_accessible_scope`, which read a
 *    grant row's mere EXISTENCE, never its `.role` value).
 *  - Mapping used below: viewer -> R (all 11 groups), editor -> RW (all 11 groups). Any OTHER
 *    legacy value found in real data (not expected, but the DB column had no CHECK constraint) maps
 *    to RW -- the plan's explicit "more-permissive-and-flagged-for-review" rule for ambiguous
 *    legacy data -- and is logged loudly so an operator can review it post-migration.
 *
 * Multi-dialect note: `account_access`'s legacy `uq_account_access_pair` UNIQUE(owner_user_id,
 * grantee_user_id) constraint (named explicitly in `backend-python-legacy/src/manifold/models/
 * user.py`, so the name is identical across all 3 alembic-generated dialects) must be replaced with
 * a 3-column UNIQUE(..., resource_group) -- the whole point of expanding 1 grant row into 11. On
 * Postgres/MariaDB this is a plain `DROP CONSTRAINT`/`DROP INDEX` + `ADD CONSTRAINT`. On SQLite,
 * inline table-level UNIQUE constraints become anonymous "autoindexes" with NO drop path at all
 * (`DROP INDEX` on an autoindex is rejected by SQLite itself) -- the only way to remove one is the
 * standard SQLite table-rebuild dance (create replacement table, copy rows, drop original, rename).
 * Verified against a real alembic-head SQLite DB via `PRAGMA index_list('account_access')`.
 */
export class Migration20260705160000_rbac_reshape extends Migration {
  override async up(): Promise<void> {
    // Use `this.execute()` (the `Migration` base class's own helper, routed through `this.ctx` --
    // the transaction the runner already opened) for every read, not a freshly created
    // EntityManager/connection. `this.getEntityManager().getConnection()` was tried first and
    // deadlocked: it acquires a SEPARATE connection from the same single-connection SQLite pool
    // the runner's transaction already holds exclusively, so its query never resolves. Nothing else
    // was keeping the event loop alive (a bare pending Promise doesn't), so the process exited
    // silently with code 0 instead of hanging visibly or throwing.
    const platform = this.config.getPlatform().constructor.name;
    const isSqlite = platform === "SqlitePlatform";

    // ---- 1. users.is_superadmin -------------------------------------------------------------
    const usersCols = await this.columnNames("users", isSqlite);
    const hasIsSuperadmin = usersCols.includes("is_superadmin");
    if (!hasIsSuperadmin) {
      // Unquoted identifiers -- `users`/`is_superadmin` are safe on every dialect, and backtick
      // quoting (MySQL/SQLite syntax) is a Postgres syntax error.
      this.addSql("alter table users add column is_superadmin boolean not null default false;");
    }
    const hasUsersRoleColumn = usersCols.includes("role");
    if (hasUsersRoleColumn) {
      // Backfill BEFORE dropping -- reads the legacy column one last time.
      this.addSql("update users set is_superadmin = true where role = 'superadmin';");
      this.addSql("alter table users drop column role;");
    }

    // ---- 2. account_access: resource_group + level -------------------------------------------
    const grantCols = await this.columnNames("account_access", isSqlite);
    const hasLegacyRole = grantCols.includes("role");
    if (!hasLegacyRole) {
      return; // Already migrated (both users and account_access sides) -- idempotent no-op.
    }

    const legacyRows = (await this.execute(
      // `account_access` has no `created_at`/`updated_at` columns -- unlike `users`, it extends
      // `UuidEntity`, not `TimestampedUuidEntity` (verified via PRAGMA table_info against a real
      // legacy-shape DB). Only select the columns that actually exist.
      "select id, owner_user_id, grantee_user_id, role, granted_at, granted_by from account_access",
    )) as Array<{
      id: string;
      owner_user_id: string;
      grantee_user_id: string;
      role: string;
      granted_at: string;
      granted_by: string | null;
    }>;

    const expanded: Array<{
      id: string;
      owner_user_id: string;
      grantee_user_id: string;
      resource_group: string;
      level: "R" | "RW";
      granted_at: string;
      granted_by: string | null;
    }> = [];
    for (const row of legacyRows) {
      let level: "R" | "RW";
      if (row.role === "viewer") {
        level = "R";
      } else if (row.role === "editor") {
        level = "RW";
      } else {
        level = "RW";
        // eslint-disable-next-line no-console
        console.warn(
          `[Migration20260705160000_rbac_reshape] account_access row ${row.id} had unexpected ` +
            `legacy role "${row.role}" (expected "viewer" or "editor") -- mapped to RW on every ` +
            `resource group per the plan's more-permissive-and-flagged-for-review rule. Review ` +
            `this grant manually post-migration.`,
        );
      }
      for (const group of RESOURCE_GROUPS) {
        expanded.push({
          id: randomUUID(),
          owner_user_id: row.owner_user_id,
          grantee_user_id: row.grantee_user_id,
          resource_group: group,
          level,
          granted_at: row.granted_at,
          granted_by: row.granted_by,
        });
      }
    }

    if (isSqlite) {
      // SQLite: no DROP CONSTRAINT/DROP INDEX path for an inline UNIQUE constraint's autoindex --
      // rebuild the table under the target shape instead.
      this.addSql(`
        create table \`account_access_new\` (
          \`id\` varchar(36) not null primary key,
          \`owner_user_id\` varchar(36) not null references \`users\` (\`id\`),
          \`grantee_user_id\` varchar(36) not null references \`users\` (\`id\`),
          \`resource_group\` varchar(32) not null,
          \`level\` varchar(2) not null,
          \`granted_at\` datetime not null,
          \`granted_by\` varchar(36) null references \`users\` (\`id\`),
          constraint \`uq_account_access_pair\` unique (\`owner_user_id\`, \`grantee_user_id\`, \`resource_group\`)
        );
      `);
      if (expanded.length > 0) {
        const insertValues = expanded
          .map(
            (r) =>
              `('${r.id}', '${r.owner_user_id}', '${r.grantee_user_id}', '${r.resource_group}', ` +
              `'${r.level}', '${r.granted_at}', ${r.granted_by ? `'${r.granted_by}'` : "null"})`,
          )
          .join(",\n  ");
        this.addSql(`
          insert into \`account_access_new\`
            (\`id\`, \`owner_user_id\`, \`grantee_user_id\`, \`resource_group\`, \`level\`, \`granted_at\`, \`granted_by\`)
          values
          ${insertValues};
        `);
      }
      this.addSql("drop table `account_access`;");
      this.addSql("alter table `account_access_new` rename to `account_access`;");
      this.addSql(
        "create index `ix_account_access_grantee_user_id` on `account_access` (`grantee_user_id`);",
      );
    } else {
      // Postgres/MariaDB: plain unqualified identifiers -- none of these names are reserved
      // words on either dialect, and backtick quoting (MySQL/SQLite syntax) is a Postgres syntax
      // error (`"..."` is Postgres's quoting instead; simplest to just not quote at all).
      this.addSql("alter table account_access add column resource_group varchar(32) null;");
      this.addSql("alter table account_access add column level varchar(2) null;");
      // Drop the legacy 2-column UNIQUE constraint BEFORE inserting the 11 per-group rows --
      // otherwise every row past the first insert-per-legacy-row violates it (same
      // owner_user_id/grantee_user_id pair, 11 times over), since resource_group isn't part of
      // the constraint's key yet. Confirmed by hitting exactly this error against a real Postgres
      // container before reordering.
      if (platform === "PostgreSqlPlatform") {
        this.addSql("alter table account_access drop constraint uq_account_access_pair;");
      } else {
        // MariaDB/MySQL: unique constraints are indexes, dropped via DROP INDEX, not DROP
        // CONSTRAINT. Unlike Postgres, MySQL/MariaDB ALSO requires the referencing side of a FK
        // to have a supporting index -- `owner_user_id`'s FK has no index of its own, only this
        // composite unique index (as its leftmost column), so dropping it outright fails with
        // "Cannot drop index ... needed in a foreign key constraint" (hit for real against a
        // MariaDB container). Add a throwaway plain index first to keep the FK satisfied; the new
        // 3-column UNIQUE constraint added below covers `owner_user_id` as its own leftmost
        // column too, so the throwaway index is dropped again once that's in place.
        this.addSql(
          "create index ix_account_access_owner_user_id_tmp on account_access (owner_user_id);",
        );
        this.addSql("alter table account_access drop index uq_account_access_pair;");
      }
      if (expanded.length > 0) {
        // `role` is still NOT NULL at this point in the transaction (its column drop is queued
        // below) -- carry a placeholder value through; it's discarded a few statements later.
        const insertValues = expanded
          .map(
            (r) =>
              `('${r.id}', '${r.owner_user_id}', '${r.grantee_user_id}', '${r.resource_group}', ` +
              `'${r.level}', '${r.granted_at}', ${r.granted_by ? `'${r.granted_by}'` : "null"}, 'migrated')`,
          )
          .join(",\n  ");
        this.addSql(
          `insert into account_access ` +
            `(id, owner_user_id, grantee_user_id, resource_group, level, granted_at, granted_by, role) ` +
            `values\n  ${insertValues};`,
        );
      }
      this.addSql(
        "delete from account_access where resource_group is null and level is null and role is not null;",
      );
      if (platform === "PostgreSqlPlatform") {
        this.addSql("alter table account_access alter column resource_group set not null;");
        this.addSql("alter table account_access alter column level set not null;");
      } else {
        // MariaDB/MySQL: no `ALTER COLUMN ... SET NOT NULL` (that's Postgres syntax) -- the whole
        // column is redeclared via `MODIFY COLUMN`.
        this.addSql("alter table account_access modify column resource_group varchar(32) not null;");
        this.addSql("alter table account_access modify column level varchar(2) not null;");
      }
      this.addSql(
        "alter table account_access add constraint uq_account_access_pair " +
          "unique (owner_user_id, grantee_user_id, resource_group);",
      );
      if (platform !== "PostgreSqlPlatform") {
        // The new 3-column UNIQUE constraint above covers `owner_user_id` as its own leftmost
        // column, so the throwaway FK-supporting index from before is now redundant.
        this.addSql("alter table account_access drop index ix_account_access_owner_user_id_tmp;");
      }
      this.addSql("alter table account_access drop column role;");
    }
  }

  override async down(): Promise<void> {
    throw new Error(
      "Migration20260705160000_rbac_reshape has no down() -- the legacy `role` string cannot be " +
        "reconstructed from 11 independent per-group grants without a lossy, ambiguous inverse " +
        "mapping (which of 11 possibly-different levels wins?). Restore from the Phase H " +
        "pre-cutover DB snapshot (BURN-IN.md §1) instead of attempting to roll back this migration.",
    );
  }

  /** Portable column-name introspection: `PRAGMA table_info` on SQLite (no `information_schema`
   *  support), `information_schema.columns` (ANSI-standard, works identically on Postgres and
   *  MariaDB) everywhere else. */
  private async columnNames(table: string, isSqlite: boolean): Promise<string[]> {
    if (isSqlite) {
      const rows = (await this.execute(`PRAGMA table_info('${table}')`)) as Array<{
        name: string;
      }>;
      return rows.map((r) => r.name);
    }
    const rows = (await this.execute(
      `select column_name as name from information_schema.columns where table_name = '${table}'`,
    )) as Array<{ name: string }>;
    return rows.map((r) => r.name);
  }
}

const RESOURCE_GROUPS = [
  "accounts",
  "transactions",
  "cards",
  "connections",
  "alarms",
  "notifiers",
  "direct_debits",
  "standing_orders",
  "identities",
  "events",
  "recurrence_profiles",
] as const;
