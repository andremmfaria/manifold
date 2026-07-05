import { Migration } from "@mikro-orm/migrations";

/**
 * Phase I.7 (plan §9 item 7): creates `instance_settings`, a NET NEW singleton table with no
 * Python/alembic counterpart. Same additive-CREATE-TABLE shape as
 * `Migration20260705170000_user_preferences.ts` (Phase I.2), just a singleton row (`id="default"`)
 * instead of one row per user.
 */
export class Migration20260705172000_instance_settings extends Migration {
  override async up(): Promise<void> {
    const platform = this.config.getPlatform().constructor.name;
    const isSqlite = platform === "SqlitePlatform";
    const isPostgres = platform === "PostgreSqlPlatform";
    const timestampType = isPostgres ? "timestamp with time zone" : "datetime";

    const exists = await this.tableExists("instance_settings", isSqlite);
    if (exists) {
      return; // Idempotent no-op -- already migrated.
    }

    this.addSql(`
      create table instance_settings (
        id varchar(36) not null primary key,
        name varchar(128) not null default 'Manifold',
        timezone varchar(64) not null default 'UTC',
        retention_days integer not null default 90,
        created_at ${timestampType} not null,
        updated_at ${timestampType} not null
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql("drop table instance_settings;");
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
