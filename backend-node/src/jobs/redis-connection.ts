import { Redis } from "ioredis";

/**
 * Shared ioredis connection factory FOR THIS MODULE'S OWN DIRECT USE (the sync lock, `lock.ts`),
 * not for BullMQ. `bullmq` vendors its own private copy of `ioredis` (a documented dual-package
 * hazard) whose `Redis`/`RedisOptions` types are structurally incompatible with this package's
 * top-level `ioredis` dependency at the TYPE level (confirmed empirically -- passing a `Redis`
 * instance from THIS import to `new Queue(..., {connection})` fails to typecheck: "Property
 * 'connecting' is protected but type 'AbstractConnector' is not a class derived from
 * 'AbstractConnector'"). `queue.ts`/`worker.ts` therefore take a plain `RedisConnectionOptions`
 * object (`parseRedisUrl`'s output below) instead of a live client instance, so BullMQ constructs
 * and owns its own internal ioredis connection using its own vendored copy -- a plain object
 * literal has no such nominal-class incompatibility.
 */
export function createRedisConnection(redisUrl: string): Redis {
  return new Redis(redisUrl, { maxRetriesPerRequest: null });
}

/** Reads `REDIS_URL`, matching `config.py`'s `Settings.redis_url` default. */
export function redisUrlFromEnv(): string {
  return process.env.REDIS_URL ?? "redis://manifold-redis:6379/0";
}

export interface RedisConnectionOptions {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db?: number;
  /** BullMQ v5's own hard requirement for any `Worker`/scheduler connection. */
  maxRetriesPerRequest: null;
}

/** Parses a `redis://[user:pass@]host[:port][/db]` URL into a plain options object BullMQ's
 *  vendored ioredis can consume without ever touching this package's own `ioredis` import. */
export function parseRedisUrl(redisUrl: string): RedisConnectionOptions {
  const url = new URL(redisUrl);
  const dbSegment = url.pathname.replace(/^\//, "");
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 6379,
    username: url.username || undefined,
    password: url.password || undefined,
    db: dbSegment ? Number(dbSegment) : undefined,
    maxRetriesPerRequest: null,
  };
}
