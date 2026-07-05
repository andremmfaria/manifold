/**
 * Dev/local entrypoint. Phase A's seed scaffolding (in-memory `/api/v1/users` demo routes/store)
 * is retired -- see this repo's Phase F1 report: the demo `src/store/users.ts` and its test were
 * deleted outright (cleaner than keeping dead code around given Phase G already plans removing
 * seed scaffolding; `src/handlers/users.ts` now holds the REAL `users` resource-group handler).
 *
 * This file wires the real app (`app.ts`) against a MikroORM instance for local development only.
 * It deliberately does NOT implement Phase F2 task 6's app-startup lifecycle (stale-`SyncRun`
 * sweep, health probe, bootstrap-superadmin invocation order) -- that sequencing, and the
 * production-grade multi-dialect connection setup (Postgres/MariaDB, BullMQ worker/scheduler
 * processes, migration checks), belongs to the concurrently-developed `src/startup/`/`src/cli/`
 * tier and Phase H's infra cutover. Swap this file's `MikroORM.init(...)` call for that startup
 * module's real bootstrap once it lands.
 */
import "reflect-metadata";
import { MikroORM } from "@mikro-orm/sqlite";

import { createApp } from "./app.js";
import { ALL_ENTITIES } from "./entities/index.js";

const secretKey = process.env.SECRET_KEY;
if (!secretKey) {
  throw new Error("SECRET_KEY environment variable is required");
}

const orm = await MikroORM.init({
  dbName: process.env.DATABASE_URL ?? ":memory:",
  entities: [...ALL_ENTITIES],
  discovery: { warnWhenNoEntities: false },
});

const app = createApp({ orm, secretKey });

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  // eslint-disable-next-line no-console
  console.log(`backend-node listening on :${port}`);
});
