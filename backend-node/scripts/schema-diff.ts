#!/usr/bin/env node
/**
 * Phase C task 5: information_schema-normalized semantic schema diff, alembic head vs MikroORM
 * `SchemaGenerator`, across SQLite/Postgres/MariaDB. Ground truth is a real database that had
 * `alembic upgrade head` run against it (see docs/schema-baseline.md) -- NOT `create_all`, and
 * NOT a hand-rolled DDL text diff (raw DDL is a human aid only, never the pass/fail signal, per
 * ADR #6 / plan §8 Phase C task 5).
 *
 * Implementation: builds on MikroORM's own `SchemaComparator` (the same engine that powers
 * `orm.schema.getUpdateSchemaSQL()` / migrations) rather than re-deriving information_schema
 * introspection by hand -- it already normalizes column types/defaults per dialect (see
 * `SchemaComparator.diffColumn`/`hasSameDefaultValue`). Seven additional normalization passes are
 * applied on top, all empirically justified against real alembic-head SQLite/Postgres/MariaDB
 * databases built in this phase (see comments below and docs/schema-baseline.md
 * "Re-verification"):
 *
 *   1. Drop `changedColumns` entries whose `changedProperties` map is empty. MikroORM's SQLite
 *      DDL generator conservatively lists a column as "changed" (forcing a full copy-and-rebuild,
 *      SQLite's only way to alter columns) even when the comparator found zero actual property
 *      differences -- verified directly against a real alembic-head `users` table: `is_active`/
 *      `must_change_password` appear in `changedColumns` with `changedProperties: {}`, i.e. no
 *      real diff, just rebuild noise.
 *   2. Match `addedIndexes`/`removedIndexes` and `addedForeignKeys`/`removedForeignKeys` pairs by
 *      structural signature (columns + unique/primary flag for indexes; columns + referenced
 *      table/columns + delete rule for FKs) when names differ, instead of requiring exact name
 *      equality. This is dialect-independent and covers two distinct real cases: (a) the 4
 *      columns neither alembic nor this port names explicitly (`users.username`/`email`,
 *      `refresh_tokens.token_hash`, `oauth_states.state` -- all `unique=True` inline in the
 *      Python model with no `name=`, so each side free-generates its own default constraint
 *      name); (b) on SQLite specifically, ALL constraint names are lost on introspection, even
 *      for FKs/uniques the migrations DO name explicitly (verified: `fk_accounts_identity_id`,
 *      `fk_oauth_states_user_id`, and `fk_transactions_recurrence_profile_id_recurrence_profiles`
 *      -- all 3 of Phase C task 0's named FKs -- come back from `PRAGMA foreign_key_list` with no
 *      name at all; MikroORM's SQLite introspector synthesizes `<table>_<col>_foreign` for them,
 *      same as it would for an unnamed FK). Every one of these is still checked structurally
 *      (columns/target/rule); only the constraint's NAME is untestable on SQLite, which is an
 *      inherent SQLite catalog limitation, not a laxness in this tool. On PostgreSQL, the 3 named
 *      FKs and task-4 named UNIQUE constraints match by exact name (this fallback is never
 *      invoked there). On MariaDB they still need this fallback for a different reason -- see
 *      point 6.
 *   3. SQLite-only: recover named table-level UNIQUE constraints via raw `PRAGMA
 *      index_list`/`index_info`, matched by column set. MikroORM's SQLite introspection doesn't
 *      just rename these (like FKs) -- it drops them from its table model entirely (verified:
 *      `uq_accounts_provider_account` never appears in `fromTable.getIndexes()` under any name,
 *      autoindex or otherwise), so the signature-matching in point 2 has no "removed" counterpart
 *      to pair against. The raw PRAGMA data still has it, under an opaque
 *      `sqlite_autoindex_<table>_<n>` name.
 *   4. SQLite-only: recover CHECK constraints via a substring match against
 *      `sqlite_master.sql`'s raw DDL text. MikroORM's SQLite driver does not introspect CHECK
 *      constraints at all (verified: `fromTable.getChecks()` is always `[]` against a real
 *      alembic-head DB, even for `ck_account_identities_origin`, which is right there in the
 *      table's literal `CREATE TABLE` text) -- there is no `PRAGMA` for CHECK constraints, so a
 *      raw-DDL-text check is the only way to confirm one exists.
 *   5. Normalize FK `deleteRule` `"restrict"` and `"no action"` to the same bucket before
 *      building the point-2 signature. MariaDB's `information_schema` reports an FK with no
 *      explicit `ON DELETE` as literally `"restrict"`; this port's entities (and Postgres/SQLite
 *      introspection) report the same "no cascade requested" state as `"no action"`. Both enforce
 *      identical behavior -- verified empirically against a real alembic-head MariaDB DB: this
 *      is exactly what caused every one of this schema's non-CASCADE FKs to show up as a false
 *      missing+extra pair on MariaDB before this normalization (this is point 6's "different
 *      reason" from point 2's note above -- a delete-rule spelling difference, not a name
 *      difference; MariaDB actually does preserve FK constraint names correctly).
 *   6. MariaDB-only: drop `removedIndexes` findings that are InnoDB's mandatory auto-created
 *      supporting index for an FK column with no explicitly-declared index of its own (e.g.
 *      `refresh_tokens.session_id` -> a plain index literally named `session_id` appears on the
 *      real alembic-head MariaDB DB, absent from MikroORM's computed target). InnoDB requires an
 *      index on every FK column and silently adds one at DDL time if neither side declared one;
 *      since both this port's entities and the Python migrations declare the identical FK without
 *      an explicit index, InnoDB would add the identical supporting index if this port's schema
 *      were actually applied live -- this is a mandatory side effect of the (already-verified) FK
 *      itself, not a real schema difference.
 *   7. MariaDB-only: treat a `changedIndexes` entry as a non-issue when the introspected
 *      (`fromTable`) index under the same name has an identical (columns, unique, primary)
 *      signature to the target -- i.e. the only thing that differs is metadata this tool doesn't
 *      model. Concretely: a plain (non-unique) index on an unbounded `TEXT` column
 *      (`ix_refresh_tokens_token_hash`) requires an explicit key-length prefix on MariaDB/InnoDB;
 *      neither the Python migration nor this port's entity specifies one, so MariaDB silently
 *      applies its own default prefix (verified empirically: 768 bytes) rather than erroring --
 *      the index still covers the exact same column on both sides.
 *
 * Whitelist (exactly two entries, per docs/schema-baseline.md -- no others permitted):
 *   - `alembic_version` (DRIFT D): alembic's own bookkeeping table, not modeled in Node.
 *   - `email_suppression.address_hmac` column-type difference on the MariaDB dialect only
 *     (task 8): `VARBINARY(32)` in this port vs the Python model's unbounded `BLOB`.
 */
import "reflect-metadata";
import { MikroORM } from "@mikro-orm/core";
import type { IDatabaseDriver } from "@mikro-orm/core";
import { ALL_ENTITIES } from "../src/entities/index.js";

type Dialect = "sqlite" | "postgresql" | "mariadb";

interface DialectTarget {
  dialect: Dialect;
  label: string;
  connect: () => Promise<MikroORM<IDatabaseDriver>>;
}

const WHITELISTED_TABLES = new Set(["alembic_version"]);

/** DatabaseSchema/DatabaseTable/DatabaseIndex etc. are all loosely typed (`any`-ish) across
 *  @mikro-orm/sql's public surface -- this script treats them as plain data and never imports
 *  their types, only the comparator's diff shape it reads back out. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Diff = any;

/**
 * `SchemaComparator` is not part of `@mikro-orm/sql`'s public `exports` map (verified: only `"."`
 * is exported) -- it is the internal engine `orm.schema.getUpdateSchemaSQL()` uses under the
 * hood. Reached here via `import.meta.resolve` (never a hardcoded filesystem path, so this
 * works on any machine/CI runner) rather than re-implementing dialect-aware column/default/type
 * normalization from scratch, which is exactly the hard part this class already gets right (see
 * module doc comment). Pinned exactly to `@mikro-orm/core` 7.1.5 everywhere in this repo, so the
 * internal path is stable for as long as that pin holds; bumping the MikroORM pin later should
 * re-verify this path still exists.
 */
async function loadSchemaComparatorClass(): Promise<new (platform: unknown) => Diff> {
  const sqlPackageJsonUrl = import.meta.resolve("@mikro-orm/sql/package.json");
  const schemaComparatorUrl = new URL("./schema/SchemaComparator.js", sqlPackageJsonUrl);
  const mod = (await import(schemaComparatorUrl.href)) as {
    SchemaComparator: new (platform: unknown) => Diff;
  };
  return mod.SchemaComparator;
}

function tableWhitelisted(name: string): boolean {
  return WHITELISTED_TABLES.has(name);
}

function isMariaDbAddressHmacDivergence(
  dialect: Dialect,
  tableName: string,
  columnName: string,
): boolean {
  return (
    dialect === "mariadb" && tableName === "email_suppression" && columnName === "address_hmac"
  );
}

/** Real diff signal: at least one property actually differs (task 8 whitelist may empty this
 *  out entirely for `email_suppression.address_hmac` on MariaDB). */
function filterChangedColumns(
  dialect: Dialect,
  tableName: string,
  changedColumns: Record<string, Diff>,
): Record<string, Diff> {
  const kept: Record<string, Diff> = {};
  for (const [columnName, colDiff] of Object.entries(changedColumns)) {
    if (isMariaDbAddressHmacDivergence(dialect, tableName, columnName)) {
      continue; // task 8: whitelisted divergence.
    }
    const changedProperties = colDiff.changedProperties ?? {};
    if (Object.keys(changedProperties).length === 0) {
      continue; // SQLite full-rebuild noise (see module doc comment, point 1).
    }
    kept[columnName] = colDiff;
  }
  return kept;
}

function indexSignature(index: Diff): string {
  const cols = [...(index.columnNames ?? [])].sort().join(",");
  return `${cols}|unique=${Boolean(index.unique)}|primary=${Boolean(index.primary)}`;
}

/**
 * FK constraint NAMES are only reliably introspectable on Postgres/MariaDB. SQLite's
 * `PRAGMA foreign_key_list` carries no constraint-name column at all -- verified empirically:
 * even `fk_accounts_identity_id` (an explicitly-named FK in both the alembic migration's literal
 * DDL text and this port's entity) comes back from MikroORM's SQLite introspection as an
 * auto-synthesized `accounts_identity_id_foreign`, because SQLite's own catalog has nothing else
 * to report. Matching by (columns, referenced table, referenced columns, delete rule) instead of
 * name sidesteps this SQLite catalog limitation while still catching any FK that's genuinely
 * pointed at the wrong table/column/cascade-rule on any dialect.
 */
/**
 * MariaDB's `information_schema` reports an unspecified `ON DELETE` action as the literal string
 * `"restrict"`; MikroORM's own generated DDL (and Postgres/SQLite's introspection) reports the
 * same "no explicit action" state as `"no action"`. Both enforce identical behavior (block the
 * delete if references exist) -- `RESTRICT` and `NO ACTION` are simply two SQL-standard names for
 * the same non-cascading default, and this schema only ever uses one or the other to mean "no
 * cascade was requested" (verified: every FK in this schema besides the two documented CASCADEs
 * -- `refresh_tokens.user_id`, `oauth_states.connection_id` -- has no explicit `ondelete=` in the
 * Python migrations at all). Normalizing both spellings to one bucket avoids flagging this as a
 * false difference; `cascade`/`set null`/`set default` are left untouched since those really are
 * distinct, meaningful behaviors.
 */
function normalizeDeleteRule(rule: string | undefined): string {
  const lower = (rule ?? "").toLowerCase();
  return lower === "restrict" ? "no action" : lower;
}

function fkSignature(fk: Diff): string {
  const cols = [...(fk.columnNames ?? [])].sort().join(",");
  const refCols = [...(fk.referencedColumnNames ?? [])].sort().join(",");
  return `${cols}|ref=${fk.referencedTableName}(${refCols})|onDelete=${normalizeDeleteRule(fk.deleteRule)}`;
}

/**
 * MariaDB-only (point 7): a plain (non-unique) index on an unbounded `TEXT` column requires an
 * explicit key-length prefix on MariaDB/InnoDB; when neither the Python migration
 * (`op.create_index("ix_refresh_tokens_token_hash", ...)`, no length given) nor this port's
 * entity specifies one, MariaDB silently applies its own default prefix (verified empirically:
 * `768` bytes) rather than erroring. This shows up as a `changedIndexes` entry purely because the
 * introspected index carries that engine-injected prefix-length metadata (`columns[].length`)
 * that this port's declarative target schema has no equivalent for -- the index covers the exact
 * same column, same table, same uniqueness on both sides. Detected by checking that the
 * introspected (`fromTable`) index under the same name has an identical column set / unique /
 * primary signature to the target -- if so, the "change" is attributable only to
 * MariaDB-injected metadata this tool does not model, not a real difference.
 */
function isMariaDbTextIndexPrefixOnlyChange(
  name: string,
  changedIdx: Diff,
  tableDiff: Diff,
): boolean {
  const fromTable = tableDiff.fromTable;
  if (!fromTable?.getIndexes) return false;
  const fromIdx = (fromTable.getIndexes() as Diff[]).find((i) => i.keyName === name);
  if (!fromIdx) return false;
  return indexSignature(fromIdx) === indexSignature(changedIdx);
}

/** Reconciles added/removed pairs (indexes or FKs) that are the same constraint under a
 *  different name, per a caller-supplied signature function (see `indexSignature`/`fkSignature`
 *  doc comments for why name alone is not a reliable comparison key on every dialect). */
function filterBySignature(
  added: Record<string, Diff>,
  removed: Record<string, Diff>,
  signature: (x: Diff) => string,
): { added: Record<string, Diff>; removed: Record<string, Diff> } {
  const keptAdded = { ...added };
  const keptRemoved = { ...removed };

  for (const [addedName, addedItem] of Object.entries(added)) {
    const sig = signature(addedItem);
    const match = Object.entries(keptRemoved).find(([, r]) => signature(r) === sig);
    if (match) {
      delete keptAdded[addedName];
      delete keptRemoved[match[0]];
    }
  }
  return { added: keptAdded, removed: keptRemoved };
}

/**
 * MariaDB-only (point 5): InnoDB requires an index on every FK column and silently creates one
 * (named after the column, e.g. `user_id`) at `CREATE TABLE`/`ADD CONSTRAINT` time if no
 * explicitly-declared index already covers it -- verified empirically: every FK column in this
 * schema that has no explicit `ix_...` index (per docs/schema-baseline.md, e.g.
 * `refresh_tokens.session_id`, `notifier_configs.user_id`) shows up as an "extra" index on the
 * real alembic-head MariaDB DB, entirely absent from MikroORM's computed target schema. This is
 * not a real schema difference: it is a mandatory side effect of the FK constraint itself (which
 * both schemas declare identically), not something the Python migrations or this port's entities
 * chose to add -- if this port's entities were actually applied to a live MariaDB via
 * `SchemaGenerator.create()`, InnoDB would silently add the exact same supporting index. Detected
 * here by checking whether the "extra" index is a plain (non-unique, non-primary) single/multi
 * column index whose column set exactly matches some FK's column set on the same table.
 */
function isInnoDbAutoSupportIndex(index: Diff, tableDiff: Diff): boolean {
  if (index.unique || index.primary) return false;
  const cols = [...(index.columnNames ?? [])].sort().join(",");
  const fromTable = tableDiff.fromTable;
  if (!fromTable?.getForeignKeys) return false;
  const fks = Object.values(fromTable.getForeignKeys()) as Diff[];
  return fks.some((fk) => [...(fk.columnNames ?? [])].sort().join(",") === cols);
}

interface TableFinding {
  table: string;
  kind: string;
  detail: string;
}

async function diffTables(
  dialect: Dialect,
  diff: Diff,
  checkRawUniqueExists?: (tableName: string, columnNames: string[]) => Promise<boolean>,
  checkRawCheckConstraintExists?: (tableName: string, checkName: string) => Promise<boolean>,
): Promise<TableFinding[]> {
  const findings: TableFinding[] = [];

  for (const tableName of Object.keys(diff.newTables ?? {})) {
    if (!tableWhitelisted(tableName)) {
      findings.push({ table: tableName, kind: "missing_table_in_alembic_head", detail: tableName });
    }
  }
  for (const tableName of Object.keys(diff.removedTables ?? {})) {
    if (!tableWhitelisted(tableName)) {
      findings.push({ table: tableName, kind: "extra_table_not_in_entities", detail: tableName });
    }
  }

  for (const [tableName, tableDiff] of Object.entries(diff.changedTables ?? {}) as [
    string,
    Diff,
  ][]) {
    if (tableWhitelisted(tableName)) continue;

    for (const col of Object.keys(tableDiff.addedColumns ?? {})) {
      findings.push({ table: tableName, kind: "added_column", detail: col });
    }
    for (const col of Object.keys(tableDiff.removedColumns ?? {})) {
      findings.push({ table: tableName, kind: "removed_column", detail: col });
    }
    for (const [oldName, newName] of Object.entries(tableDiff.renamedColumns ?? {})) {
      findings.push({
        table: tableName,
        kind: "renamed_column",
        detail: `${oldName} -> ${newName}`,
      });
    }

    const changedColumns = filterChangedColumns(dialect, tableName, tableDiff.changedColumns ?? {});
    for (const [col, colDiff] of Object.entries(changedColumns)) {
      const props = Object.keys(colDiff.changedProperties ?? {}).join(", ");
      findings.push({ table: tableName, kind: "changed_column", detail: `${col} (${props})` });
    }

    const { added: addedIndexes, removed: removedIndexes } = filterBySignature(
      tableDiff.addedIndexes ?? {},
      tableDiff.removedIndexes ?? {},
      indexSignature,
    );
    for (const [name, idx] of Object.entries(addedIndexes)) {
      if (idx.unique && checkRawUniqueExists) {
        const existsRaw = await checkRawUniqueExists(tableName, idx.columnNames ?? []);
        if (existsRaw) continue; // SQLite catalog limitation, see module doc comment.
      }
      findings.push({ table: tableName, kind: "missing_index_in_alembic_head", detail: name });
    }
    for (const [name, idx] of Object.entries(removedIndexes)) {
      if (dialect === "mariadb" && isInnoDbAutoSupportIndex(idx, tableDiff)) {
        continue; // InnoDB auto-support-index quirk, see module doc comment.
      }
      findings.push({ table: tableName, kind: "extra_index_not_in_entities", detail: name });
    }
    for (const [name, changedIdx] of Object.entries(tableDiff.changedIndexes ?? {})) {
      if (
        dialect === "mariadb" &&
        isMariaDbTextIndexPrefixOnlyChange(name, changedIdx, tableDiff)
      ) {
        continue; // MariaDB TEXT-index prefix-length quirk, see module doc comment.
      }
      findings.push({ table: tableName, kind: "changed_index", detail: name });
    }

    const { added: addedForeignKeys, removed: removedForeignKeys } = filterBySignature(
      tableDiff.addedForeignKeys ?? {},
      tableDiff.removedForeignKeys ?? {},
      fkSignature,
    );
    for (const name of Object.keys(addedForeignKeys)) {
      findings.push({ table: tableName, kind: "missing_fk_in_alembic_head", detail: name });
    }
    for (const name of Object.keys(removedForeignKeys)) {
      findings.push({ table: tableName, kind: "extra_fk_not_in_entities", detail: name });
    }
    for (const name of Object.keys(tableDiff.changedForeignKeys ?? {})) {
      findings.push({ table: tableName, kind: "changed_fk", detail: name });
    }

    for (const name of Object.keys(tableDiff.addedChecks ?? {})) {
      if (checkRawCheckConstraintExists && (await checkRawCheckConstraintExists(tableName, name))) {
        continue; // SQLite catalog limitation, see module doc comment.
      }
      findings.push({ table: tableName, kind: "missing_check_in_alembic_head", detail: name });
    }
    for (const name of Object.keys(tableDiff.removedChecks ?? {})) {
      findings.push({ table: tableName, kind: "extra_check_not_in_entities", detail: name });
    }
    for (const name of Object.keys(tableDiff.changedChecks ?? {})) {
      findings.push({ table: tableName, kind: "changed_check", detail: name });
    }
  }

  return findings;
}

async function runDialect(
  target: DialectTarget,
): Promise<{ dialect: Dialect; findings: TableFinding[] }> {
  const orm = await target.connect();
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const schemaGen = orm.schema as any;
    const { fromSchema, toSchema } = await schemaGen.prepareSchemaForComparison({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const platform = (orm as any).config.getPlatform();
    const SchemaComparator = await loadSchemaComparatorClass();
    const comparator = new SchemaComparator(platform);
    const diff = comparator.compare(fromSchema, toSchema);

    // SQLite-only supplementary check (point 3, module doc comment): named table-level UNIQUE
    // constraints (`CONSTRAINT name UNIQUE (...)`) are invisible to MikroORM's own SQLite
    // introspection -- they don't even surface under an auto-generated name the way FKs do, they
    // are dropped entirely (verified: `uq_accounts_provider_account` never appears in
    // `fromTable.getIndexes()` at all). Falling back to raw `PRAGMA index_list`/`index_info`
    // recovers the ground truth the wrapped introspection discards.
    let checkRawUniqueExists:
      ((tableName: string, columnNames: string[]) => Promise<boolean>) | undefined;
    // SQLite-only supplementary check (point 4, module doc comment): table-level CHECK
    // constraints aren't introspected by MikroORM's SQLite driver AT ALL (verified:
    // `fromTable.getChecks()` is always `[]`, even though `ck_account_identities_origin` is
    // right there in the table's literal `CREATE TABLE` text in `sqlite_master`) -- there is no
    // `PRAGMA` for CHECK constraints, so the only way to recover them is a substring match
    // against the raw DDL text SQLite stores verbatim.
    let checkRawCheckConstraintExists:
      ((tableName: string, checkName: string) => Promise<boolean>) | undefined;
    if (target.dialect === "sqlite") {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const connection = (orm.em as any).getConnection();
      checkRawUniqueExists = async (tableName, columnNames) => {
        const indexList = (await connection.execute(`PRAGMA index_list('${tableName}')`)) as Array<{
          name: string;
          unique: number;
        }>;
        const wanted = [...columnNames].sort().join(",");
        for (const idx of indexList) {
          if (!idx.unique) continue;
          const info = (await connection.execute(`PRAGMA index_info('${idx.name}')`)) as Array<{
            name: string;
          }>;
          const actual = info
            .map((r) => r.name)
            .sort()
            .join(",");
          if (actual === wanted) return true;
        }
        return false;
      };
      checkRawCheckConstraintExists = async (tableName, checkName) => {
        const rows = (await connection.execute(
          `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = '${tableName}'`,
        )) as Array<{ sql: string }>;
        return rows.length > 0 && rows[0].sql.includes(checkName);
      };
    }

    const findings = await diffTables(
      target.dialect,
      diff,
      checkRawUniqueExists,
      checkRawCheckConstraintExists,
    );
    return { dialect: target.dialect, findings };
  } finally {
    await orm.close();
  }
}

async function main() {
  const sqliteDbPath = process.env.SCHEMA_DIFF_SQLITE_PATH;
  const pgUrl = process.env.SCHEMA_DIFF_POSTGRES_URL;
  const mariadbUrl = process.env.SCHEMA_DIFF_MARIADB_URL;

  const targets: DialectTarget[] = [];

  if (sqliteDbPath) {
    targets.push({
      dialect: "sqlite",
      label: `sqlite (${sqliteDbPath})`,
      connect: async () => {
        const { MikroORM: SqliteMikroORM } = await import("@mikro-orm/sqlite");
        return SqliteMikroORM.init({
          dbName: sqliteDbPath,
          entities: [...ALL_ENTITIES],
          discovery: { warnWhenNoEntities: false },
        });
      },
    });
  }
  if (pgUrl) {
    targets.push({
      dialect: "postgresql",
      label: `postgresql (${pgUrl})`,
      connect: async () => {
        const { MikroORM: PgMikroORM } = await import("@mikro-orm/postgresql");
        return PgMikroORM.init({
          clientUrl: pgUrl,
          entities: [...ALL_ENTITIES],
          discovery: { warnWhenNoEntities: false },
        });
      },
    });
  }
  if (mariadbUrl) {
    targets.push({
      dialect: "mariadb",
      label: `mariadb (${mariadbUrl})`,
      connect: async () => {
        const { MikroORM: MariaMikroORM } = await import("@mikro-orm/mariadb");
        return MariaMikroORM.init({
          clientUrl: mariadbUrl,
          entities: [...ALL_ENTITIES],
          discovery: { warnWhenNoEntities: false },
        });
      },
    });
  }

  if (targets.length === 0) {
    console.error(
      "No dialect targets configured. Set SCHEMA_DIFF_SQLITE_PATH / SCHEMA_DIFF_POSTGRES_URL / " +
        "SCHEMA_DIFF_MARIADB_URL (any subset) to a real alembic-head database for each dialect " +
        "you want to check.",
    );
    process.exit(2);
  }

  let anyFailed = false;
  for (const target of targets) {
    console.log(`\n=== schema-diff: ${target.label} ===`);
    const { findings } = await runDialect(target);
    if (findings.length === 0) {
      console.log("PASS -- zero semantic differences vs alembic head.");
      continue;
    }
    anyFailed = true;
    console.log(`FAIL -- ${findings.length} semantic difference(s):`);
    for (const f of findings) {
      console.log(`  [${f.table}] ${f.kind}: ${f.detail}`);
    }
  }

  process.exit(anyFailed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
