import "fastify";
import type { AppDb } from "../db/index.js";
import type { KeyProvider } from "../crypto/key-provider.js";

export interface Actor {
  id: string;
  is_admin: boolean;
}

declare module "fastify" {
  interface FastifyInstance {
    db: AppDb;
    keyProvider: KeyProvider;
  }
  interface FastifyRequest {
    actor: Actor | null;
    sessionId: string | null;
  }
}
