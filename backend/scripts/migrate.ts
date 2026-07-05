#!/usr/bin/env node
/**
 * Phase I migration runner. NOT wired into any automatic startup path or Docker service --
 * migrations are applied deliberately by an operator (`npm run migration:up -w backend`), only
 * after the relevant burn-in/rollback gate has passed for whichever phase introduced them (Phase I
 * item 5's RBAC reshape is gated on Phase H's BURN-IN.md checklist, since it's the first migration
 * to land after cutover). The `migrate` service in docker-compose.yml/dev.yml stays
 * schema-VERIFICATION only (`scripts/migrate-verify.ts`); this script is for direct, manual
 * operator use, never invoked by compose.
 *
 * Usage: DATABASE_URL=... SECRET_KEY=... npx tsx scripts/migrate.ts <up|down|pending|list>
 */
import "reflect-metadata";
import { Migrator } from "@mikro-orm/migrations";

import { createOrmFromEnv } from "../src/startup/db.js";

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL environment variable is required");
    process.exit(2);
  }

  const command = process.argv[2] ?? "pending";
  if (!["up", "down", "pending", "list"].includes(command)) {
    console.error(`Unknown command "${command}". Usage: migrate.ts <up|down|pending|list>`);
    process.exit(2);
  }

  const orm = await createOrmFromEnv(databaseUrl);
  Migrator.register(orm);

  try {
    const migrator = orm.migrator;
    if (command === "pending") {
      const pending = await migrator.getPending();
      console.log(`${pending.length} pending migration(s):`);
      for (const m of pending) console.log(`  ${m.name}`);
    } else if (command === "list") {
      const executed = await migrator.getExecuted();
      console.log(`${executed.length} executed migration(s):`);
      for (const m of executed) console.log(`  ${m.name}`);
    } else if (command === "up") {
      const applied = await migrator.up();
      console.log(`Applied ${applied.length} migration(s):`);
      for (const m of applied) console.log(`  ${m.name}`);
    } else if (command === "down") {
      const reverted = await migrator.down();
      console.log(`Reverted ${reverted.length} migration(s):`);
      for (const m of reverted) console.log(`  ${m.name}`);
    }
  } finally {
    await orm.close();
  }
}

main().catch((err) => {
  console.error("migrate.ts failed:", err);
  process.exit(1);
});
