import path from "node:path";
import { Client } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import * as schema from "../../drizzle/schema.pg.js";
import { runRoundtripChecks } from "./run-roundtrip.js";

const CONNECTION_STRING =
  process.env.POSTGRES_URL ?? "postgres://manifold:manifold@localhost:55432/manifold_verify";

export async function verifyPostgres(): Promise<void> {
  const client = new Client({ connectionString: CONNECTION_STRING });
  await client.connect();
  try {
    const db = drizzle(client, { schema });
    await migrate(db, {
      migrationsFolder: path.resolve(import.meta.dirname, "../../drizzle/migrations/postgres"),
    });
    await runRoundtripChecks(db, schema, "postgres");
  } finally {
    await client.end();
  }
}
