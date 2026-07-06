/**
 * Plain-data table/column spec — the one shared source of truth described in
 * the v0 plan's Assumption 6. Drizzle has no dialect-agnostic table builder
 * (`sqliteTable`/`pgTable`/`mysqlTable` are genuinely distinct APIs), so this
 * file defines *data*, not a Drizzle schema. Three adapters
 * (`schema.sqlite.ts`, `schema.pg.ts`, `schema.mysql.ts`) each read this data
 * and call the real dialect-specific builder.
 *
 * Column `type` never maps to a native dialect-specific construct
 * (no pg/mysql ENUM, no native JSON column) — every non-scalar value is
 * TEXT with app-level (de)serialization, per system-design.md §4's
 * cross-dialect storage rule.
 */

export type ColumnType =
  /** App-generated UUID string, always exactly 36 characters. */
  | "id"
  /** Free-form/bounded text — plaintext labels, enums-as-strings, ciphertext (base64), serialized JSON. */
  | "text"
  /** 32-bit signed integer — must fit i32 range on every dialect (pg/mysql `integer`/`int` are 32-bit). */
  | "integer"
  | "boolean"
  /** Stored as an ISO-8601 UTC string (TEXT) on every dialect — sidesteps sqlite/pg/mysql
   *  datetime precision/timezone differences entirely; (de)serialization is app-level. */
  | "timestamp";

export interface ColumnSpec {
  name: string;
  type: ColumnType;
  nullable?: boolean;
  primaryKey?: boolean;
  unique?: boolean;
  /** Literal default value (booleans/integers only — timestamps/ids are always app-supplied). */
  default?: string | number | boolean;
  /** Column is a logical enum; values are documentation only (still stored as `text`, no native enum type). */
  enumValues?: readonly string[];
  /** Foreign key reference, resolved by table name (adapters look the target table up by name). */
  references?: { table: string; column: string };
  /**
   * Bounded max length for `text` columns that participate in a unique
   * constraint or index. MySQL/MariaDB cannot index/unique a native TEXT
   * column without a key-length workaround, so the mysql adapter emits
   * `varchar(length)` for any `text` column carrying this; sqlite/pg
   * adapters emit plain `text()` regardless (neither dialect needs it).
   * Unset means "unbounded" — reserved for ciphertext/JSON/raw-payload
   * columns that are never indexed.
   */
  length?: number;
}

export interface TableSpec {
  name: string;
  columns: ColumnSpec[];
  uniqueConstraints?: { name: string; columns: string[] }[];
  indexes?: { name: string; columns: string[] }[];
}
