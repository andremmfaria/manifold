import { Migration } from "@mikro-orm/migrations";

/**
 * Phase I.4 (plan §9 item 4, LAST of the non-I.4 Phase I items): creates the 5 NET NEW tables
 * backing passkeys/TOTP/recovery-codes (`.plans/redesign/passkeys-2fa-design.md` §2/§5). Pure
 * additive CREATE TABLE x5, no existing table touched, no backfill (existing users get zero rows
 * in all 5 -- `is2faEnabled` computes false, login behavior is completely unchanged for them).
 * Order-independent of I.5's RBAC reshape migration, per the design doc.
 *
 * Each table is guarded independently (not one sentinel check for all 5) -- MariaDB's DDL
 * auto-commits per-statement (no multi-statement DDL transaction the way SQLite/Postgres migrations
 * run under), so a crash partway through a first attempt could leave a partial set on that one
 * dialect; per-table guards make a re-run always converge instead of erroring on "already exists".
 */
export class Migration20260705190000_two_factor extends Migration {
  override async up(): Promise<void> {
    const platform = this.config.getPlatform().constructor.name;
    const isSqlite = platform === "SqlitePlatform";
    const isPostgres = platform === "PostgreSqlPlatform";
    const timestampType = isPostgres ? "timestamp with time zone" : "datetime";
    const jsonType = isPostgres ? "jsonb" : "text";
    const blobType = isPostgres ? "bytea" : "blob";

    if (!(await this.tableExists("webauthn_credentials", isSqlite))) {
      this.addSql(`
        create table webauthn_credentials (
          id varchar(36) not null primary key,
          user_id varchar(36) not null references users (id) on delete cascade,
          credential_id text not null unique,
          public_key ${blobType} not null,
          counter integer not null,
          transports ${jsonType} null,
          aaguid text null,
          backed_up boolean not null,
          device_type varchar(32) null,
          label ${blobType} null,
          last_used_at ${timestampType} null,
          created_at ${timestampType} not null
        );
      `);
      this.addSql(
        "create index ix_webauthn_credentials_user_id on webauthn_credentials (user_id);",
      );
    }

    if (!(await this.tableExists("user_totp", isSqlite))) {
      this.addSql(`
        create table user_totp (
          user_id varchar(36) not null primary key references users (id) on delete cascade,
          secret ${blobType} not null,
          confirmed_at ${timestampType} null,
          last_used_step integer null,
          created_at ${timestampType} not null,
          updated_at ${timestampType} not null
        );
      `);
    }

    if (!(await this.tableExists("recovery_codes", isSqlite))) {
      this.addSql(`
        create table recovery_codes (
          id varchar(36) not null primary key,
          user_id varchar(36) not null references users (id) on delete cascade,
          code_hash text not null unique,
          used_at ${timestampType} null,
          created_at ${timestampType} not null
        );
      `);
      this.addSql("create index ix_recovery_codes_user_id on recovery_codes (user_id);");
    }

    if (!(await this.tableExists("webauthn_challenges", isSqlite))) {
      this.addSql(`
        create table webauthn_challenges (
          id varchar(36) not null primary key,
          user_id varchar(36) null references users (id) on delete cascade,
          challenge text not null,
          ceremony varchar(20) not null,
          expires_at ${timestampType} not null,
          created_at ${timestampType} not null
        );
      `);
      this.addSql(
        "create index ix_webauthn_challenges_user_id on webauthn_challenges (user_id);",
      );
    }

    if (!(await this.tableExists("mfa_throttle", isSqlite))) {
      this.addSql(`
        create table mfa_throttle (
          user_id varchar(36) not null primary key references users (id) on delete cascade,
          failed_count integer not null default 0,
          locked_until ${timestampType} null,
          updated_at ${timestampType} not null
        );
      `);
    }
  }

  override async down(): Promise<void> {
    this.addSql("drop table mfa_throttle;");
    this.addSql("drop table webauthn_challenges;");
    this.addSql("drop table recovery_codes;");
    this.addSql("drop table user_totp;");
    this.addSql("drop table webauthn_credentials;");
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
