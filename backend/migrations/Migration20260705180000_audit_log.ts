import { Migration } from "@mikro-orm/migrations";

/**
 * Phase I.6 (plan §9 item 6): creates `audit_log`, a NET NEW table with no Python/alembic
 * counterpart. Pure additive CREATE TABLE, same idempotent shape as every other Phase I
 * migration in this port (`tableExists` guard, dialect-branched column types).
 *
 * FK to `users` is nullable + `on delete set null` (not cascade) -- an audit entry must outlive
 * the actor user row it refers to (matches `user_invites.invited_by_user_id`'s own FK shape).
 */
export class Migration20260705180000_audit_log extends Migration {
  override async up(): Promise<void> {
    const platform = this.config.getPlatform().constructor.name;
    const isSqlite = platform === "SqlitePlatform";
    const isPostgres = platform === "PostgreSqlPlatform";
    const timestampType = isPostgres ? "timestamp with time zone" : "datetime";
    const jsonType = isPostgres ? "jsonb" : "text";

    const exists = await this.tableExists("audit_log", isSqlite);
    if (exists) {
      return; // Idempotent no-op -- already migrated.
    }

    this.addSql(`
      create table audit_log (
        id varchar(36) not null primary key,
        actor_user_id varchar(36) null references users (id) on delete set null,
        action text not null,
        target_type text null,
        target_id text null,
        metadata ${jsonType} null,
        ip_address text null,
        occurred_at ${timestampType} not null
      );
    `);
    this.addSql("create index ix_audit_log_actor_user_id on audit_log (actor_user_id);");
    this.addSql("create index ix_audit_log_occurred_at on audit_log (occurred_at);");
  }

  override async down(): Promise<void> {
    this.addSql("drop table audit_log;");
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
