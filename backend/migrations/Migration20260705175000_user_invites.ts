import { Migration } from "@mikro-orm/migrations";

/**
 * Phase I.12 (plan §9 item 12): creates `user_invites`, a NET NEW table with no Python/alembic
 * counterpart. Pure additive `CREATE TABLE` -- FKs to `users` (both `user_id`, the invitee, and
 * `invited_by_user_id`, the admin who sent it) but no reshaping of any existing table, so no
 * dialect-specific constraint surgery is needed (unlike I.5). Idempotent.
 */
export class Migration20260705175000_user_invites extends Migration {
  override async up(): Promise<void> {
    const platform = this.config.getPlatform().constructor.name;
    const isSqlite = platform === "SqlitePlatform";
    const isPostgres = platform === "PostgreSqlPlatform";
    const timestampType = isPostgres ? "timestamp with time zone" : "datetime";

    const exists = await this.tableExists("user_invites", isSqlite);
    if (exists) {
      return; // Idempotent no-op -- already migrated.
    }

    this.addSql(`
      create table user_invites (
        id varchar(36) not null primary key,
        user_id varchar(36) not null references users (id) on delete cascade,
        invited_by_user_id varchar(36) null references users (id) on delete set null,
        token_hash varchar(64) not null unique,
        expires_at ${timestampType} not null,
        accepted_at ${timestampType} null,
        created_at ${timestampType} not null
      );
    `);
    this.addSql("create index ix_user_invites_user_id on user_invites (user_id);");
  }

  override async down(): Promise<void> {
    this.addSql("drop table user_invites;");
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
