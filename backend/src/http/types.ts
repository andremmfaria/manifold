import "fastify";
import type { Queue } from "bullmq";
import type { AppDb } from "../db/index.js";
import type { KeyProvider } from "../crypto/key-provider.js";
import type { SyncJobPayload } from "../queue/connection.js";

export interface Actor {
  id: string;
  is_admin: boolean;
}

declare module "fastify" {
  interface FastifyInstance {
    db: AppDb;
    keyProvider: KeyProvider;
    syncQueue: Queue<SyncJobPayload>;
  }
  interface FastifyRequest {
    actor: Actor | null;
    sessionId: string | null;
  }
}
