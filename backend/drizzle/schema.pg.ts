import { pgTable, text, integer, boolean, uniqueIndex, index } from "drizzle-orm/pg-core";
import { tableSpecs } from "./spec/tables.js";
import type { ColumnSpec, TableSpec } from "./spec/types.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tables: Record<string, any> = {};

// See schema.sqlite.ts for why `any` is contained to this build-time plumbing.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildColumn(spec: ColumnSpec): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let col: any;
  switch (spec.type) {
    case "id":
      col = text(spec.name);
      break;
    case "text":
      // pg `text` has no indexing-length restriction, so bounded `length`
      // hints (mysql-only concern) are ignored here.
      col = text(spec.name);
      break;
    case "integer":
      col = integer(spec.name);
      break;
    case "boolean":
      col = boolean(spec.name);
      break;
    case "timestamp":
      col = text(spec.name);
      break;
  }
  if (!spec.nullable && !spec.primaryKey) col = col.notNull();
  if (spec.default !== undefined) col = col.default(spec.default);
  if (spec.unique) col = col.unique();
  return col;
}

function buildTable(spec: TableSpec) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const columns: Record<string, any> = {};
  for (const c of spec.columns) {
    let col = buildColumn(c);
    if (c.primaryKey) col = col.primaryKey();
    if (c.references) {
      const refTable = tables[c.references.table];
      const refCol = refTable[c.references.column];
      col = col.references(() => refCol);
    }
    columns[c.name] = col;
  }

  // `as any`: TS's overload resolution for the (name, columns, extraConfig)
  // form gets confused once `columns` is a `Record<string, any>` (see buildColumn
  // above) — the runtime call is exactly the documented API shape, this only
  // suppresses a misleading overload-selection error, not a real type hole
  // (every export below is already `any`-typed via the `tables` map).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const table = (pgTable as any)(spec.name, columns, (t: any) => {
    // Array form (not the deprecated keyed-object form) per the current
    // drizzle-orm table-builder API.
    const extras: unknown[] = [];
    for (const uq of spec.uniqueConstraints ?? []) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      extras.push((uniqueIndex(uq.name) as any).on(...uq.columns.map((cn) => t[cn])));
    }
    for (const ix of spec.indexes ?? []) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      extras.push((index(ix.name) as any).on(...ix.columns.map((cn) => t[cn])));
    }
    return extras;
  });

  tables[spec.name] = table;
  return table;
}

for (const spec of tableSpecs) buildTable(spec);

export const user = tables.user;
export const session = tables.session;
export const invite = tables.invite;
export const connection = tables.connection;
export const syncRun = tables.sync_run;
export const account = tables.account;
export const providerAccountLink = tables.provider_account_link;
export const balanceSnapshot = tables.balance_snapshot;
export const transaction = tables.transaction;
export const instanceSettings = tables.instance_settings;
