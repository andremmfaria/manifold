import * as age from "age-encryption";
import type { FastifyInstance } from "fastify";
import type { Queue } from "bullmq";
import { createDb, type AppDb } from "../../db/index.js";
import { AgeKeyfileProvider } from "../../crypto/providers/age-keyfile.js";
import type { SyncJobPayload } from "../../queue/connection.js";
import { buildApp } from "../app.js";

const CSRF_HEADERS = { "x-manifold-client": "spa" };

/** Fake queue for tests that don't exercise the sync pipeline itself — avoids
 * requiring a live Redis for every HTTP-layer test. Records enqueued job
 * payloads so a test can assert *that* a sync was enqueued without needing
 * BullMQ to actually process it. */
export function createFakeSyncQueue(): Queue<SyncJobPayload> & { added: SyncJobPayload[] } {
  const added: SyncJobPayload[] = [];
  return {
    added,
    add: async (_name: string, data: SyncJobPayload) => {
      added.push(data);
      return {} as never;
    },
  } as unknown as Queue<SyncJobPayload> & { added: SyncJobPayload[] };
}

export async function createTestApp(
  syncQueue: Queue<SyncJobPayload> = createFakeSyncQueue(),
): Promise<{ app: FastifyInstance; db: AppDb; close: () => void }> {
  const { db, close } = createDb("file::memory:");
  const identity = await age.generateIdentity();
  const keyProvider = AgeKeyfileProvider.fromIdentity(identity);
  const app = await buildApp({ db, keyProvider, syncQueue });
  return { app, db, close };
}

export function withCsrf(headers: Record<string, string> = {}): Record<string, string> {
  return { ...CSRF_HEADERS, ...headers };
}
