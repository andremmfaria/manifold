import path from "node:path";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import * as schema from "../../drizzle/schema.mysql.js";
import { runRoundtripChecks } from "./run-roundtrip.js";

const CONNECTION_STRING =
  process.env.MYSQL_URL ?? "mysql://manifold:manifold@localhost:53306/manifold_verify";

export async function verifyMysql(): Promise<void> {
  const connection = await mysql.createConnection(CONNECTION_STRING);
  try {
    const db = drizzle(connection, { schema, mode: "default" });
    await migrate(db, {
      migrationsFolder: path.resolve(import.meta.dirname, "../../drizzle/migrations/mysql"),
    });
    await runRoundtripChecks(db, schema, "mysql (mariadb)");
  } finally {
    await connection.end();
  }
}
