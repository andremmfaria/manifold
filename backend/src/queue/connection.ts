import { Queue, Worker, type ConnectionOptions, type Processor } from "bullmq";

/**
 * BullMQ Queue+Worker wiring off REDIS_URL (system-design.md §3/§12) — sync
 * runs (and, from v1, alarm evaluation + notifier dispatch) are BullMQ
 * jobs, never processed synchronously in a request handler.
 *
 * Deliberately does *not* construct our own `ioredis` client and hand it to
 * BullMQ: BullMQ vendors its own nested `ioredis` copy, and passing an
 * instance from a separately-installed `ioredis` produces a real
 * (TypeScript-caught) class-identity mismatch between the two copies'
 * private fields. Passing a plain options object instead lets BullMQ
 * construct its own internal client from its own bundled ioredis.
 */
export const SYNC_QUEUE_NAME = "sync-connection";

export interface SyncJobPayload {
  connectionId: string;
}

export function parseRedisUrlToConnectionOptions(redisUrl: string): ConnectionOptions {
  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 6379,
    username: url.username || undefined,
    password: url.password || undefined,
    db: url.pathname && url.pathname.length > 1 ? Number(url.pathname.slice(1)) : undefined,
    // BullMQ requires this exact setting — it manages blocking connections
    // for its worker/queue internals itself.
    maxRetriesPerRequest: null,
  };
}

export function createSyncQueue(connection: ConnectionOptions): Queue<SyncJobPayload> {
  return new Queue<SyncJobPayload>(SYNC_QUEUE_NAME, { connection });
}

export function createSyncWorker(
  connection: ConnectionOptions,
  processor: Processor<SyncJobPayload>,
): Worker<SyncJobPayload> {
  return new Worker<SyncJobPayload>(SYNC_QUEUE_NAME, processor, { connection });
}
