#!/usr/bin/env node
/**
 * Node port of the Python `manifold` CLI entrypoint (`cli.py`'s `click.group()`). Command names/
 * args/options are parity-matched exactly: `create-user <username> <password> [--role]
 * [--must-change-password]`, `backfill-identities` (no args), `check-config` (no args).
 *
 * Each command's business logic lives in its own module (`create-user.ts`/`backfill-
 * identities.ts`/`check-config.ts`) as a plain, unit-testable function -- this file is only
 * process/argv/exit-code wiring, matching the plan's "CLI module owns process/argv wiring only"
 * convention.
 */
import "reflect-metadata";
import { Command } from "commander";

import { createOrmFromEnv } from "../startup/db.js";
import { runBackfillIdentities } from "./backfill-identities.js";
import { checkConfig } from "./check-config.js";
import { runCreateUser } from "./create-user.js";

function requireSecretKey(): string {
  const secretKey = process.env.SECRET_KEY;
  if (!secretKey) {
    throw new Error("SECRET_KEY environment variable is required");
  }
  return secretKey;
}

function databaseUrlFromEnv(): string {
  return process.env.DATABASE_URL ?? "sqlite+aiosqlite:///data/manifold.db";
}

const program = new Command();
program.name("manifold");

program
  .command("create-user")
  .argument("<username>")
  .argument("<password>")
  .option("--role <role>", "regular|superadmin", "regular")
  .option("--must-change-password", "force a password change on first login", false)
  .action(
    async (
      username: string,
      password: string,
      opts: { role: string; mustChangePassword: boolean },
    ) => {
      if (opts.role !== "regular" && opts.role !== "superadmin") {
        console.error(`ERROR: --role must be "regular" or "superadmin"`);
        process.exitCode = 1;
        return;
      }
      const secretKey = requireSecretKey();
      const orm = await createOrmFromEnv(databaseUrlFromEnv());
      try {
        const result = await runCreateUser(
          orm,
          {
            username,
            password,
            role: opts.role,
            mustChangePassword: opts.mustChangePassword,
          },
          secretKey,
        );
        console.log(`Created user '${result.username}' with role '${result.role}'.`);
      } finally {
        await orm.close();
      }
    },
  );

program.command("backfill-identities").action(async () => {
  const secretKey = requireSecretKey();
  const orm = await createOrmFromEnv(databaseUrlFromEnv());
  try {
    const result = await runBackfillIdentities(orm, secretKey);
    console.log(
      `Backfill complete: users=${result.usersProcessed} processed=${result.accountsProcessed} skipped=${result.accountsSkipped}`,
    );
  } finally {
    await orm.close();
  }
});

program.command("check-config").action(() => {
  const result = checkConfig(process.env);
  for (const warning of result.warnings) {
    console.log(`WARN: ${warning}`);
  }
  if (!result.ok) {
    for (const error of result.errors) {
      console.error(`ERROR: ${error}`);
    }
    process.exitCode = 1;
    return;
  }
  for (const line of result.info) {
    console.log(`OK  ${line}`);
  }
  console.log("Configuration OK");
});

program.parseAsync(process.argv);
