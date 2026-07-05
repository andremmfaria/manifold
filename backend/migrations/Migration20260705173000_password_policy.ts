import { Migration } from "@mikro-orm/migrations";

/**
 * Phase I.8 (plan §9 item 8): adds 5 password-policy/lockout columns to the EXISTING
 * `instance_session_settings` table (extends it rather than creating a new table, per the
 * survey done before implementing this item -- matches
 * `backend/src/entities/instance.ts`'s `InstanceSessionSettings` doc comment). Pure additive
 * `ALTER TABLE ADD COLUMN` -- no reshaping, no dialect-specific constraint surgery (unlike I.5),
 * so a single portable statement set works across all 3 dialects. Idempotent (checks column
 * existence first).
 */
export class Migration20260705173000_password_policy extends Migration {
  override async up(): Promise<void> {
    const platform = this.config.getPlatform().constructor.name;
    const isSqlite = platform === "SqlitePlatform";

    const cols = await this.columnNames("instance_session_settings", isSqlite);
    if (cols.includes("password_min_length")) {
      return; // Idempotent no-op -- already migrated.
    }

    this.addSql(
      "alter table instance_session_settings add column password_min_length integer not null default 8;",
    );
    this.addSql(
      "alter table instance_session_settings add column password_require_uppercase boolean not null default false;",
    );
    this.addSql(
      "alter table instance_session_settings add column password_require_number boolean not null default false;",
    );
    this.addSql(
      "alter table instance_session_settings add column lockout_threshold integer not null default 0;",
    );
    this.addSql(
      "alter table instance_session_settings add column lockout_duration_minutes integer not null default 15;",
    );
  }

  override async down(): Promise<void> {
    this.addSql("alter table instance_session_settings drop column password_min_length;");
    this.addSql("alter table instance_session_settings drop column password_require_uppercase;");
    this.addSql("alter table instance_session_settings drop column password_require_number;");
    this.addSql("alter table instance_session_settings drop column lockout_threshold;");
    this.addSql("alter table instance_session_settings drop column lockout_duration_minutes;");
  }

  /** Same portable-introspection approach as the other Phase I migrations. */
  private async columnNames(table: string, isSqlite: boolean): Promise<string[]> {
    if (isSqlite) {
      const rows = (await this.execute(`PRAGMA table_info('${table}')`)) as Array<{
        name: string;
      }>;
      return rows.map((r) => r.name);
    }
    const rows = (await this.execute(
      `select column_name as name from information_schema.columns where table_name = '${table}'`,
    )) as Array<{ name: string }>;
    return rows.map((r) => r.name);
  }
}
