import { Migration } from "@mikro-orm/migrations";

/**
 * Phase I.2 (plan §9 item 2): creates `user_preferences`, a NET NEW table with no Python/alembic
 * counterpart (see `backend/src/entities/preferences.ts`'s doc comment). Pure additive
 * `CREATE TABLE` -- no existing data to reshape, unlike I.5's migration -- so this is a much
 * simpler dry run: idempotent (guarded by an information_schema/PRAGMA existence check, same
 * portable-introspection approach as I.5's migration) and safe to re-run.
 *
 * Only genuine cross-dialect difference: the timestamp column type name (`datetime` on
 * SQLite/MariaDB vs `timestamp with time zone` on Postgres -- confirmed against this project's own
 * existing tables via `PRAGMA table_info`/`psql \d`/`DESCRIBE` during Phase I.5's dialect testing).
 */
export class Migration20260705170000_user_preferences extends Migration {
  override async up(): Promise<void> {
    const platform = this.config.getPlatform().constructor.name;
    const isSqlite = platform === "SqlitePlatform";
    const isPostgres = platform === "PostgreSqlPlatform";
    const timestampType = isPostgres ? "timestamp with time zone" : "datetime";

    const exists = await this.tableExists("user_preferences", isSqlite);
    if (exists) {
      return; // Idempotent no-op -- already migrated.
    }

    this.addSql(`
      create table user_preferences (
        user_id varchar(36) not null primary key references users (id),
        currency varchar(3) not null default 'GBP',
        default_page varchar(32) not null default 'overview',
        date_format varchar(8) not null default 'iso',
        number_format varchar(32) not null default 'comma_group_period_decimal',
        created_at ${timestampType} not null,
        updated_at ${timestampType} not null
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql("drop table user_preferences;");
  }

  /** Same portable-introspection approach as `Migration20260705160000_rbac_reshape.ts`. */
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
