import { desc, eq } from "drizzle-orm";
import type { AppDb } from "../db/index.js";
import { syncRun } from "../../drizzle/schema.sqlite.js";

export interface SyncRunRow {
  id: string;
  connection_id: string;
  started_at: string;
  finished_at: string | null;
  status: "ok" | "error";
  records_fetched: number;
  error_message: string | null;
}

function rowFromRecord(row: Record<string, unknown>): SyncRunRow {
  return {
    id: row.id as string,
    connection_id: row.connection_id as string,
    started_at: row.started_at as string,
    finished_at: (row.finished_at as string | null) ?? null,
    status: row.status as "ok" | "error",
    records_fetched: row.records_fetched as number,
    error_message: (row.error_message as string | null) ?? null,
  };
}

export async function insertSyncRun(db: AppDb, row: SyncRunRow): Promise<void> {
  await db.insert(syncRun).values(row);
}

export async function listSyncRunsByConnection(
  db: AppDb,
  connectionId: string,
): Promise<SyncRunRow[]> {
  const rows = await db
    .select()
    .from(syncRun)
    .where(eq(syncRun.connection_id, connectionId))
    .orderBy(desc(syncRun.started_at));
  return (rows as Record<string, unknown>[]).map(rowFromRecord);
}
