import { Migration } from "@mikro-orm/migrations";

/**
 * Phase I.9 (plan §9 item 9): creates `job_run_status`, a NET NEW table with no Python/alembic
 * counterpart. Same additive-CREATE-TABLE shape as the other Phase I migrations -- one row per
 * cron job name (4 total), no FK to any other table.
 */
export class Migration20260705174000_job_run_status extends Migration {
  override async up(): Promise<void> {
    const platform = this.config.getPlatform().constructor.name;
    const isSqlite = platform === "SqlitePlatform";
    const isPostgres = platform === "PostgreSqlPlatform";
    const timestampType = isPostgres ? "timestamp with time zone" : "datetime";

    const exists = await this.tableExists("job_run_status", isSqlite);
    if (exists) {
      return; // Idempotent no-op -- already migrated.
    }

    this.addSql(`
      create table job_run_status (
        job_name varchar(64) not null primary key,
        last_run_at ${timestampType} not null,
        last_status varchar(16) not null,
        last_error text null
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql("drop table job_run_status;");
  }

  private async tableExists(table: string, isSqlite: boolean): Promise<boolean> {
    if (isSqlite) {
      const rows = (await this.execute(
        `select name from sqlite_master where type = 'table' and name = '${table}'`,
      )) as Array<{ name: string }>;
      return rows.length > 0;
    }
    const rows = (await this.execute(
      `select table_name from information_schema.tables where table_name = '${table}'`,
    )) as Array<{ table_name: string }>;
    return rows.length > 0;
  }
}
