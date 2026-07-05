#!/usr/bin/env node
/**
 * Production HTTP-server entrypoint (Phase H task 1: `backend-node/Dockerfile`'s `CMD`, and the
 * production `backend` service command in `docker-compose.yml`/`docker-compose.dev.yml`, per
 * Phase H task 2).
 *
 * `src/index.ts` is explicitly the dev/local entrypoint (hardcodes `@mikro-orm/sqlite`, skips the
 * app-startup lifecycle) -- its own top-of-file comment says as much: "the production-grade
 * multi-dialect connection setup... belongs to... Phase H's infra cutover. Swap this file's
 * `MikroORM.init(...)` call for that startup module's real bootstrap once it lands." This file is
 * that swap: it wires the pieces Phase F2 task 6 / Phase F2.4 already built and tested in
 * isolation (`startup/db.ts::createOrmFromEnv`, `startup/index.ts::runStartupLifecycle`,
 * `jobs/client.ts::BullMqJobsClient`, `app.ts::createApp`) into one process, in the same order as
 * Python's `main.py::lifespan` (register providers/notifiers -> stale-run sweep -> health probe ->
 * bootstrap-superadmin -> start serving).
 *
 * Deliberately NOT this file's job: the BullMQ worker/scheduler process (`jobs/tasker.ts`, a
 * separate container per ADR #3) and the CLI (`cli/index.ts`).
 */
import "reflect-metadata";

import { createApp } from "./app.js";
import { jobsConfigFromEnv } from "./jobs/config.js";
import { BullMqJobsClient } from "./jobs/client.js";
import { createQueue } from "./jobs/queue.js";
import { parseRedisUrl } from "./jobs/redis-connection.js";
import { createOrmFromEnv } from "./startup/db.js";
import { runStartupLifecycle } from "./startup/index.js";

async function main(): Promise<void> {
  const secretKey = process.env.SECRET_KEY;
  if (!secretKey) {
    throw new Error("SECRET_KEY environment variable is required");
  }

  const databaseUrl = process.env.DATABASE_URL ?? "sqlite+aiosqlite:///data/manifold.db";
  const config = jobsConfigFromEnv();
  const appEnv = process.env.APP_ENV ?? "production";

  const orm = await createOrmFromEnv(databaseUrl);

  // Same on-demand-job queue the `manifold-tasker` process's worker drains -- constructed here
  // too (a second `Queue` producer instance is the normal BullMQ multi-process pattern) so HTTP
  // handlers can enqueue sync/notification jobs. `BullMqJobsClient`'s callers already handle a
  // Redis-down inline-execution fallback (parity item C-3, verified in parity-smoke) -- nothing
  // extra to wire here for that.
  const connectionOptions = parseRedisUrl(config.redisUrl);
  const queue = createQueue(connectionOptions);
  const jobsClient = new BullMqJobsClient(queue);

  const lifecycle = await runStartupLifecycle({
    orm,
    secretKey,
    adminEnv: {
      adminUsername: process.env.ADMIN_USERNAME,
      adminPassword: process.env.ADMIN_PASSWORD,
    },
  });
  // eslint-disable-next-line no-console
  console.log(
    `startup lifecycle: swept ${lifecycle.staleSyncRunsSwept} stale sync run(s), db healthy=${lifecycle.healthy}` +
      (lifecycle.bootstrappedSuperadminUsername
        ? `, bootstrapped superadmin '${lifecycle.bootstrappedSuperadminUsername}'`
        : ""),
  );

  const app = createApp({ orm, secretKey, appEnv, jobsClient });

  const port = Number(process.env.PORT ?? 4000);
  const server = app.listen(port, () => {
    // eslint-disable-next-line no-console
    console.log(`backend-node listening on :${port} (appEnv=${appEnv})`);
  });

  const shutdown = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await queue.close();
    await orm.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error("backend-node failed to start:", err);
  process.exit(1);
});
