import { createDb } from "./db/index.js";
import { AgeKeyfileProvider } from "./crypto/providers/age-keyfile.js";
import {
  createSyncQueue,
  createSyncWorker,
  parseRedisUrlToConnectionOptions,
} from "./queue/connection.js";
import { makeSyncProcessor } from "./queue/jobs/sync.job.js";
import { registerV0Providers } from "./providers/bootstrap.js";
import { buildApp } from "./http/app.js";

/**
 * Process entrypoint — API server + sync worker in one process (v0; can be
 * split into a separate `workers` container at deploy time with no code
 * change, system-design.md §3/§12).
 */
async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL ?? "file:./.data/manifold.db";
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
  const ageKeyfilePath = process.env.AGE_KEYFILE_PATH ?? "./secrets/manifold.age";
  const port = Number(process.env.PORT ?? 3000);

  const { db } = createDb(databaseUrl);
  const keyProvider = await AgeKeyfileProvider.fromFile(ageKeyfilePath);

  registerV0Providers();

  const connOpts = parseRedisUrlToConnectionOptions(redisUrl);
  const syncQueue = createSyncQueue(connOpts);
  const worker = createSyncWorker(connOpts, makeSyncProcessor({ db, keyProvider }));
  await worker.waitUntilReady();

  const app = await buildApp({ db, keyProvider, syncQueue, logger: true });

  await app.listen({ port, host: "0.0.0.0" });
  console.log(`Manifold API listening on :${port}`);

  const shutdown = async () => {
    await app.close();
    await worker.close();
    await syncQueue.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
