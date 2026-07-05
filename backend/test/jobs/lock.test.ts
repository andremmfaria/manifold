import assert from "node:assert/strict";
import test from "node:test";

import { Redis } from "ioredis";

import { createRedisConnection } from "../../src/jobs/redis-connection.js";
import { RedisSyncLock } from "../../src/jobs/lock.js";
import { syncLockKey } from "../../src/domain/sync-engine.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:16379";

test("RedisSyncLock: acquires once, rejects a concurrent acquire, releases cleanly", async () => {
  const client = createRedisConnection(REDIS_URL);
  try {
    const lock = new RedisSyncLock(client);
    const key = syncLockKey(`test-conn-${Date.now()}`);
    assert.equal(key.startsWith("manifold:sync:"), true);

    const first = await lock.acquire(key, 300);
    assert.equal(first, true);

    const second = await lock.acquire(key, 300);
    assert.equal(second, false, "a second acquire before release/ttl must fail");

    await lock.release(key);
    const third = await lock.acquire(key, 300);
    assert.equal(third, true, "acquire succeeds again once released");

    await lock.release(key);
  } finally {
    client.disconnect();
  }
});

test("RedisSyncLock: an acquired lock expires after its TTL", async () => {
  const client = createRedisConnection(REDIS_URL);
  try {
    const lock = new RedisSyncLock(client);
    const key = syncLockKey(`test-conn-ttl-${Date.now()}`);

    await lock.acquire(key, 1);
    const beforeExpiry = await lock.acquire(key, 1);
    assert.equal(beforeExpiry, false);

    await new Promise((resolve) => setTimeout(resolve, 1200));
    const afterExpiry = await lock.acquire(key, 1);
    assert.equal(
      afterExpiry,
      true,
      "lock must self-expire via the Redis TTL, no manual cleanup needed",
    );

    await lock.release(key);
  } finally {
    client.disconnect();
  }
});
