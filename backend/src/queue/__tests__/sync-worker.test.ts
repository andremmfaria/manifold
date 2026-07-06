import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as age from "age-encryption";
import { createInMemorySqliteDb, type SqliteDb } from "../../db/sqlite-client.js";
import { user } from "../../../drizzle/schema.sqlite.js";
import { AgeKeyfileProvider } from "../../crypto/providers/age-keyfile.js";
import { createWrappedDek } from "../../crypto/dek.js";
import { insertConnection, getConnectionById } from "../../repositories/connections.repo.js";
import { listSyncRunsByConnection } from "../../repositories/sync-runs.repo.js";
import { listAccountsByUser } from "../../repositories/accounts.repo.js";
import { registerV0Providers } from "../../providers/bootstrap.js";
import {
  createSyncQueue,
  createSyncWorker,
  parseRedisUrlToConnectionOptions,
} from "../connection.js";
import { makeSyncProcessor } from "../jobs/sync.job.js";
import { isRedisReachable } from "../is-redis-reachable.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

/**
 * Real Redis required — BullMQ has no meaningful in-memory fake. Bring up
 * `docker compose -f docker-compose.dev.yml up -d redis` before running this
 * suite (matches CI's redis service container, see .github/workflows/ci.yml).
 * Skips itself (rather than hanging on ioredis's indefinite reconnect loop)
 * if nothing is listening on REDIS_URL.
 */
const redisUp = await isRedisReachable(REDIS_URL);

describe.skipIf(!redisUp)("BullMQ sync-connection pipeline (real Redis)", () => {
  let ctx: ReturnType<typeof createInMemorySqliteDb>;
  let db: SqliteDb;
  let keyProvider: AgeKeyfileProvider;
  let queue: ReturnType<typeof createSyncQueue>;
  let worker: ReturnType<typeof createSyncWorker>;

  beforeAll(() => {
    registerV0Providers();
  });

  beforeEach(async () => {
    ctx = createInMemorySqliteDb();
    db = ctx.db;
    const identity = await age.generateIdentity();
    keyProvider = AgeKeyfileProvider.fromIdentity(identity);

    const connOpts = parseRedisUrlToConnectionOptions(REDIS_URL);
    queue = createSyncQueue(connOpts);
    worker = createSyncWorker(connOpts, makeSyncProcessor({ db, keyProvider }));
    await worker.waitUntilReady();
  });

  afterEach(async () => {
    await worker.close();
    await queue.obliterate({ force: true }).catch(() => undefined);
    await queue.close();
    ctx.close();
  });

  it("processes a sync-connection job end-to-end and records a SyncRun + derived rows", async () => {
    const dekRecord = await createWrappedDek(keyProvider);
    await db.insert(user).values({
      id: "u1",
      name: "Test User",
      email: "worker-test@example.com",
      password_hash: null,
      is_admin: false,
      is_active: true,
      dek_ciphertext: dekRecord.dekCiphertext,
      dek_wrap_version: dekRecord.dekWrapVersion,
      created_at: new Date().toISOString(),
    });

    const { unwrapDek } = await import("../../crypto/dek.js");
    const dek = await unwrapDek(keyProvider, dekRecord);

    const fixture = {
      accounts: [{ external_id: "acc-1", name: "Current", type: "current", currency: "GBP" }],
      transactions: [
        {
          external_id: "tx-1",
          account_external_id: "acc-1",
          posted_at: "2026-07-01T00:00:00.000Z",
          merchant: "Worker Test Merchant",
          description: "desc",
          amount: -20,
          currency: "GBP",
          status: "SETTLED",
        },
      ],
    };

    const connectionId = "conn-worker-1";
    await insertConnection(db, dek, {
      id: connectionId,
      user_id: "u1",
      provider: "json_import",
      display_name: "Worker Test Import",
      status: "connected",
      credentials: JSON.stringify({
        kind: "file",
        filename: "fixture.json",
        content_base64: Buffer.from(JSON.stringify(fixture), "utf8").toString("base64"),
      }),
      consent_scopes: [],
      created_at: new Date().toISOString(),
      last_sync_at: null,
    });

    await queue.add("sync", { connectionId });

    // Poll for the SyncRun row rather than waiting on the job's own promise
    // (that requires a separate QueueEvents listener/connection, an extra
    // moving part this test doesn't otherwise need).
    const deadline = Date.now() + 15_000;
    let runs = await listSyncRunsByConnection(db, connectionId);
    while (runs.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
      runs = await listSyncRunsByConnection(db, connectionId);
    }

    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe("ok");
    expect(runs[0]!.records_fetched).toBe(1);

    const accounts = await listAccountsByUser(db, "u1");
    expect(accounts).toHaveLength(1);

    const conn = await getConnectionById(db, dek, connectionId);
    expect(conn?.last_sync_at).not.toBeNull();
    expect(conn?.status).toBe("connected");
  }, 20_000);
});
