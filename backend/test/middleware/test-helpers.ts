import "reflect-metadata";
import express from "express";
import type { Express } from "express";
import { MikroORM } from "@mikro-orm/sqlite";
import { SignJWT } from "jose";

import { jwtSigningKey } from "../../src/crypto/encryption.js";
import { createAuthMiddleware, requireSuperadmin } from "../../src/middleware/auth.js";
import { authErrorHandler } from "../../src/middleware/error-handler.js";
import { createUser } from "../../src/domain/users.js";
import type { CreateUserInput } from "../../src/domain/users.js";
import { Account, AccountIdentity, ProviderConnection } from "../../src/entities/accounts.js";
import { InstanceEmailSettings, InstanceSessionSettings } from "../../src/entities/instance.js";
import { AccountAccess, RefreshToken, User, UserSession } from "../../src/entities/users.js";

export const SECRET_KEY = "test-secret-key-for-middleware-tests";

export const MIDDLEWARE_TEST_ENTITIES = [
  User,
  UserSession,
  RefreshToken,
  AccountAccess,
  InstanceSessionSettings,
  InstanceEmailSettings,
  ProviderConnection,
  Account,
  AccountIdentity,
];

export async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: MIDDLEWARE_TEST_ENTITIES,
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

export async function makeUser(
  orm: Awaited<ReturnType<typeof makeOrm>>,
  overrides: Partial<CreateUserInput> = {},
): Promise<User> {
  const em = orm.em.fork();
  return createUser(
    em,
    {
      username: overrides.username ?? `user-${Math.random().toString(36).slice(2)}`,
      password: overrides.password ?? "correct horse battery staple",
      // Phase I.5 (open item 3 hygiene fix): was `role: overrides.role ?? "member"` -- "member"
      // was never a real Role enum value, just a harmless fixture-only string tolerated because
      // this suite's own tests never round-trip a user through openapi-validator's response
      // validation. Now shares the same `isSuperadmin: false` default as
      // `test/handlers/test-helpers.ts::makeUser`.
      isSuperadmin: overrides.isSuperadmin ?? false,
      email: overrides.email ?? null,
      firstName: overrides.firstName ?? null,
      lastName: overrides.lastName ?? null,
      mustChangePassword: overrides.mustChangePassword ?? false,
    },
    SECRET_KEY,
  );
}

/** Signs a claim set exactly like `auth/jwt.ts::issueAccessToken` would, for test fixtures only --
 *  F0 does not export a signer (see `src/auth/jwt.ts`'s doc comment: signing is Phase F2.1's job).
 */
export async function signTestAccessToken(claims: {
  sub: string;
  isSuperadmin: boolean;
  sid?: string;
  expiresInSeconds?: number;
}): Promise<string> {
  const key = jwtSigningKey(SECRET_KEY);
  const now = Math.floor(Date.now() / 1000);
  let builder = new SignJWT({
    sub: claims.sub,
    is_superadmin: claims.isSuperadmin,
    ...(claims.sid !== undefined ? { sid: claims.sid } : {}),
  }).setProtectedHeader({ alg: "HS256" });
  builder = builder.setExpirationTime(now + (claims.expiresInSeconds ?? 900));
  return builder.sign(key);
}

export interface TestAppHandles {
  app: Express;
  orm: Awaited<ReturnType<typeof makeOrm>>;
}

/**
 * Minimal Express app wiring the real auth middleware chain against a handful of dummy routes
 * standing in for different resource groups (F1 doesn't exist yet) -- proves the chain applies
 * uniformly, not just to one sample route, per the plan's F0 acceptance criterion.
 */
export function buildTestApp(orm: Awaited<ReturnType<typeof makeOrm>>): Express {
  const app = express();
  app.use(express.json());

  const authMiddleware = createAuthMiddleware({
    forkEm: () => orm.em.fork(),
    secretKey: SECRET_KEY,
  });
  app.use(authMiddleware);

  // Public routes (allowlisted -- no auth should run).
  app.get("/health", (_req, res) => res.status(200).json({ status: "ok" }));
  app.post("/api/v1/auth/login", (_req, res) => res.status(200).json({ ok: true }));
  app.post("/api/v1/auth/logout", (_req, res) => res.status(200).json({ ok: true }));
  app.post("/api/v1/auth/refresh", (_req, res) => res.status(200).json({ ok: true }));
  app.get("/api/v1/providers/:type/callback", (_req, res) => res.status(200).json({ ok: true }));
  app.post("/api/v1/email/webhooks/:provider", (_req, res) => res.status(200).json({ ok: true }));

  // Protected routes standing in for distinct resource groups.
  app.get("/api/v1/accounts", (req, res) => res.status(200).json({ userId: req.authUser?.id }));
  app.get("/api/v1/users", requireSuperadmin, (req, res) =>
    res.status(200).json({ userId: req.authUser?.id }),
  );
  app.get("/api/v1/admin/jobs", requireSuperadmin, (_req, res) =>
    res.status(200).json({ ok: true }),
  );
  app.get("/api/v1/auth/me", (req, res) => res.status(200).json({ userId: req.authUser?.id }));
  app.patch("/api/v1/auth/me/password", (req, res) =>
    res.status(204).json({ userId: req.authUser?.id }),
  );

  // Route that reads the request's own DEK context (via authEm) to prove it's opened/scoped.
  app.get("/api/v1/_test/read-dek", async (req, res, next) => {
    try {
      const { requireDek } = await import("../../src/crypto/dek-context.js");
      const dek = requireDek();
      res.status(200).json({ dekHex: dek.toString("hex") });
    } catch (err) {
      next(err);
    }
  });

  app.use(authErrorHandler);
  // Fallback so an unmapped error doesn't hang the test with a 500 stack trace body.
  app.use(
    (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      // eslint-disable-next-line no-console
      console.error(err);
      res.status(500).json({ detail: { error: "internal_error" } });
    },
  );

  return app;
}

export async function requestJson(
  app: Express,
  init: {
    method: string;
    path: string;
    cookies?: Record<string, string>;
    bearer?: string;
    body?: unknown;
  },
): Promise<{ status: number; body: unknown }> {
  const server = app.listen(0);
  try {
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("failed to bind test server");
    }
    const url = `http://127.0.0.1:${address.port}${init.path}`;
    const headers: Record<string, string> = {};
    if (init.cookies) {
      headers.cookie = Object.entries(init.cookies)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join("; ");
    }
    if (init.bearer) {
      headers.authorization = `Bearer ${init.bearer}`;
    }
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    const response = await fetch(url, {
      method: init.method,
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const text = await response.text();
    const body = text.length > 0 ? JSON.parse(text) : undefined;
    return { status: response.status, body };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
