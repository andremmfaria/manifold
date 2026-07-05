import type { Redis } from "ioredis";

import type { SyncLock } from "../domain/sync-engine.js";

/**
 * Node port of `manifold.tasks._locks.acquire_lock`/`release_lock`, implementing `domain/
 * sync-engine.ts`'s injectable `SyncLock` interface. That module's own `syncLockKey()` already
 * bakes in the `manifold:` prefix (its doc comment: "the full, load-bearing Redis key is
 * `manifold:sync:{connection_id}`") -- this implementation must NOT add a second prefix, unlike
 * Python's `acquire_lock(key, ttl)`, which prepends `manifold:` itself because its caller
 * (`sync_all_active`) passes the bare `sync:{connection_id}` suffix.
 */
export class RedisSyncLock implements SyncLock {
  constructor(private readonly client: Redis) {}

  async acquire(key: string, ttlSeconds: number): Promise<boolean> {
    const result = await this.client.set(key, "1", "EX", ttlSeconds, "NX");
    return result === "OK";
  }

  async release(key: string): Promise<void> {
    await this.client.del(key);
  }
}
