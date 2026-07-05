import type { Configuration } from "@mikro-orm/core";
import { SqliteConnection, SqliteDriver } from "@mikro-orm/sqlite";

/**
 * Node port of `manifold.database.backends.sqlite.SQLiteBackend`'s `_on_connect` event listener
 * (`backend/src/manifold/database/backends/sqlite.py`): `journal_mode=WAL`, `synchronous=NORMAL`,
 * `foreign_keys=ON`. `foreign_keys=ON` specifically gates whether SQLite honors any of this
 * schema's CASCADE deletes (inventory finding F9) -- without it, `refresh_tokens.user_id` and
 * `oauth_states.connection_id`'s `ondelete=CASCADE` are silently no-ops on SQLite.
 *
 * MikroORM's stock `SqliteConnection.connect()` already runs `pragma foreign_keys = on`
 * unconditionally (verified: `@mikro-orm/sql/dialects/sqlite/BaseSqliteConnection.js`) -- this
 * subclass adds the two PRAGMAs Python sets that MikroORM does not (`journal_mode`/`synchronous`),
 * applied at the same connect-time hook point rather than as a one-off post-init call, so it
 * fires again on any reconnect.
 */
class ManifoldSqliteConnection extends SqliteConnection {
  override async connect(options?: Parameters<SqliteConnection["connect"]>[0]): Promise<void> {
    await super.connect(options);
    await this.execute("pragma journal_mode = WAL");
    await this.execute("pragma synchronous = NORMAL");
  }
}

/** Drop-in replacement for `SqliteDriver` that wires `ManifoldSqliteConnection` in place of the
 *  stock one. Pass as MikroORM's `driver` config option. */
export class ManifoldSqliteDriver extends SqliteDriver {
  constructor(config: Configuration) {
    super(config);
    // @ts-expect-error `connection` is a public field on AbstractSqlDriver but the SqliteDriver
    // .d.ts doesn't widen its type to accept a subclass -- safe: same constructor signature.
    this.connection = new ManifoldSqliteConnection(config);
  }
}
