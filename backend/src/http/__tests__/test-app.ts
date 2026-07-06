import * as age from "age-encryption";
import type { FastifyInstance } from "fastify";
import { createDb, type AppDb } from "../../db/index.js";
import { AgeKeyfileProvider } from "../../crypto/providers/age-keyfile.js";
import { buildApp } from "../app.js";

const CSRF_HEADERS = { "x-manifold-client": "spa" };

export async function createTestApp(): Promise<{
  app: FastifyInstance;
  db: AppDb;
  close: () => void;
}> {
  const { db, close } = createDb("file::memory:");
  const identity = await age.generateIdentity();
  const keyProvider = AgeKeyfileProvider.fromIdentity(identity);
  const app = await buildApp({ db, keyProvider });
  return { app, db, close };
}

export function withCsrf(headers: Record<string, string> = {}): Record<string, string> {
  return { ...CSRF_HEADERS, ...headers };
}
