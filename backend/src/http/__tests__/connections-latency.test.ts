import { afterEach, describe, expect, it } from "vitest";
import { createDb } from "../../db/index.js";
import * as age from "age-encryption";
import { AgeKeyfileProvider } from "../../crypto/providers/age-keyfile.js";
import { buildApp } from "../app.js";
import {
  createSyncQueue,
  createSyncWorker,
  parseRedisUrlToConnectionOptions,
} from "../../queue/connection.js";
import { isRedisReachable } from "../../queue/is-redis-reachable.js";
import { withCsrf } from "./test-app.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const SLOW_JOB_MS = 2000;

/**
 * Milestone 4 acceptance: "POST /connections returns 201 before the worker
 * has processed the job (test mocks a slow worker and asserts response
 * latency is independent of job duration)." Uses a real BullMQ queue +
 * worker (deliberately slow) against real Redis — a fake queue can't prove
 * a *timing* independence claim, only that enqueueing happened. Skips
 * itself if no Redis is reachable (see is-redis-reachable.ts).
 */
const redisUp = await isRedisReachable(REDIS_URL);

describe.skipIf(!redisUp)("POST /connections latency independence from job processing time", () => {
  let close: (() => void) | undefined;
  let workerClose: (() => Promise<void>) | undefined;
  let queueClose: (() => Promise<void>) | undefined;

  afterEach(async () => {
    if (workerClose) await workerClose();
    if (queueClose) await queueClose();
    close?.();
  });

  it("responds in well under the artificial job duration", async () => {
    const { db, close: closeDb } = createDb("file::memory:");
    close = closeDb;
    const identity = await age.generateIdentity();
    const keyProvider = AgeKeyfileProvider.fromIdentity(identity);

    const connOpts = parseRedisUrlToConnectionOptions(REDIS_URL);
    const queue = createSyncQueue(connOpts);
    queueClose = () => queue.close();

    // Deliberately slow processor — the request must not wait for this.
    const worker = createSyncWorker(connOpts, async () => {
      await new Promise((r) => setTimeout(r, SLOW_JOB_MS));
    });
    await worker.waitUntilReady();
    workerClose = () => worker.close();

    const app = await buildApp({ db, keyProvider, syncQueue: queue });

    const bootstrapRes = await app.inject({
      method: "POST",
      url: "/auth/bootstrap",
      headers: withCsrf(),
      payload: {
        name: "Admin",
        email: "admin@example.com",
        password: "correct horse battery staple",
      },
    });
    const cookie = bootstrapRes.cookies.find((c) => c.name === "manifold_session")!.value;

    const fixture = {
      accounts: [{ external_id: "acc-1", name: "Current", type: "current", currency: "GBP" }],
      transactions: [],
    };

    const start = Date.now();
    const res = await app.inject({
      method: "POST",
      url: "/connections",
      headers: withCsrf(),
      cookies: { manifold_session: cookie },
      payload: {
        provider: "json_import",
        display_name: "Slow Worker Test",
        source: {
          kind: "file",
          filename: "fixture.json",
          content_base64: Buffer.from(JSON.stringify(fixture), "utf8").toString("base64"),
        },
      },
    });
    const elapsedMs = Date.now() - start;

    expect(res.statusCode).toBe(201);
    // The job takes SLOW_JOB_MS to process; the HTTP response must return
    // in a small fraction of that — proving it never waited on the worker.
    expect(elapsedMs).toBeLessThan(SLOW_JOB_MS / 2);
  }, 20_000);
});
