import { Migration } from "@mikro-orm/migrations";

/**
 * Phase I.3 (plan §9 item 3): creates `notification_preferences`, a NET NEW table with no
 * Python/alembic counterpart. Same shape/rationale as
 * `Migration20260705170000_user_preferences.ts` (Phase I.2) -- pure additive `CREATE TABLE`,
 * idempotent, only cross-dialect difference is the timestamp column type name.
 */
export class Migration20260705171000_notification_preferences extends Migration {
  override async up(): Promise<void> {
    const platform = this.config.getPlatform().constructor.name;
    const isSqlite = platform === "SqlitePlatform";
    const isPostgres = platform === "PostgreSqlPlatform";
    const timestampType = isPostgres ? "timestamp with time zone" : "datetime";

    const exists = await this.tableExists("notification_preferences", isSqlite);
    if (exists) {
      return; // Idempotent no-op -- already migrated.
    }

    // `boolean` + `true`/`false` literals work uniformly across all 3 dialects (SQLite accepts
    // both as a dynamic-typing convenience since 3.23+, storing them as 0/1 -- already relied on
    // by Migration20260705160000_rbac_reshape.ts's `is_superadmin boolean ... default false`,
    // verified working there against a real SQLite container).
    this.addSql(`
      create table notification_preferences (
        user_id varchar(36) not null primary key references users (id),
        alarm_fires boolean not null default true,
        large_transaction boolean not null default true,
        sync_failures boolean not null default true,
        weekly_summary boolean not null default false,
        security_alerts boolean not null default true,
        created_at ${timestampType} not null,
        updated_at ${timestampType} not null
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql("drop table notification_preferences;");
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
