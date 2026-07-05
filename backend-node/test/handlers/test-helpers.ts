import "reflect-metadata";
import type { Express } from "express";
import { MikroORM } from "@mikro-orm/sqlite";

import { createApp } from "../../src/app.js";
import { ALL_ENTITIES } from "../../src/entities/index.js";
import { createUser } from "../../src/domain/users.js";
import type { CreateUserInput } from "../../src/domain/users.js";
import { NoopJobsClient } from "../../src/jobs/client.js";
import type { JobsClient } from "../../src/jobs/client.js";

/**
 * Shared test scaffolding for Phase F1/F2.1 handler-layer integration tests -- the same shape as
 * `test/middleware/test-helpers.ts`, but builds the REAL app (`src/app.ts::createApp`) against the
 * FULL entity set, instead of a hand-rolled stand-in Express app with dummy routes (F0's own tests
 * don't need real handlers; F1's do).
 */

export const SECRET_KEY = "test-secret-key-for-handler-tests";

export async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [...ALL_ENTITIES],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

export async function makeUser(
  orm: Awaited<ReturnType<typeof makeOrm>>,
  overrides: Partial<CreateUserInput> = {},
) {
  const em = orm.em.fork();
  return createUser(
    em,
    {
      username: overrides.username ?? `user-${Math.random().toString(36).slice(2)}`,
      password: overrides.password ?? "correct horse battery staple",
      // NOTE (flagged, not "fixed" elsewhere): the contract's `Role` enum is exactly
      // `"regular" | "superadmin"` (matches the live Python `cli.py --role` choices) --
      // `test/middleware/test-helpers.ts::makeUser` defaults to `"member"` instead, which is a
      // harmless fixture-only string there (F0's own tests never round-trip a user through
      // openapi-validator's response validation), but WOULD 500 here, since this suite exercises
      // the real contract-validated app. Defaulting to `"regular"` for this suite's fixtures.
      role: overrides.role ?? "regular",
      email: overrides.email ?? null,
      firstName: overrides.firstName ?? null,
      lastName: overrides.lastName ?? null,
      mustChangePassword: overrides.mustChangePassword ?? false,
    },
    SECRET_KEY,
  );
}

export function buildApp(
  orm: Awaited<ReturnType<typeof makeOrm>>,
  opts: { appEnv?: string; jobsClient?: JobsClient } = {},
): Express {
  return createApp({
    orm,
    secretKey: SECRET_KEY,
    // "development" (not the config default "production") so `secure_cookies` is false --
    // matches every other test in this repo running over plain HTTP, never TLS.
    appEnv: opts.appEnv ?? "development",
    jobsClient: opts.jobsClient ?? new NoopJobsClient(),
  });
}

export interface RawResponse {
  status: number;
  body: unknown;
  /** Parsed `name -> value` map from every `Set-Cookie` header on the response (attributes like
   *  `Max-Age`/`Path` are dropped -- tests only need the value to round-trip into the next
   *  request's `Cookie` header). */
  cookies: Record<string, string>;
  /** Raw `Set-Cookie` lines, for tests that need to assert on flags (`HttpOnly`, `SameSite`, ...). */
  rawSetCookie: string[];
  /** `Location` response header, if any -- populated regardless of `redirect` mode so a test can
   *  assert on it even when `redirect: "manual"` is NOT passed (Phase F1 `providerCallback`
   *  redirect test additive need; see `request()`'s `redirect` option doc comment). */
  location?: string;
}

export async function request(
  app: Express,
  init: {
    method: string;
    path: string;
    cookies?: Record<string, string>;
    bearer?: string;
    body?: unknown;
    headers?: Record<string, string>;
    /** Forwarded to the underlying `fetch()` call -- defaults to `fetch`'s own default ("follow")
     *  when omitted, so every pre-existing call site is unaffected. Pass `"manual"` to inspect a
     *  redirect response (status + `Location` header) without `fetch` transparently following it
     *  (Phase F1's `providerCallback` test needs this: the `Location` target is an arbitrary
     *  `frontend_url` with no server listening in tests, so following it would just fail/hang). */
    redirect?: "follow" | "error" | "manual";
  },
): Promise<RawResponse> {
  const server = app.listen(0);
  try {
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("failed to bind test server");
    }
    const url = `http://127.0.0.1:${address.port}${init.path}`;
    const headers: Record<string, string> = { ...init.headers };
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
      redirect: init.redirect,
    });
    const text = await response.text();
    // A redirect response (`res.redirect()`) sends a small non-JSON HTML body ("Found.
    // Redirecting to ...") -- fall back to the raw text instead of throwing, additive to the
    // pre-existing "always JSON" assumption every other call site still relies on.
    let body: unknown;
    if (text.length > 0) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    const rawSetCookie = response.headers.getSetCookie?.() ?? [];
    const cookies: Record<string, string> = {};
    for (const line of rawSetCookie) {
      const first = line.split(";")[0] ?? "";
      const eq = first.indexOf("=");
      if (eq === -1) {
        continue;
      }
      cookies[first.slice(0, eq).trim()] = decodeURIComponent(first.slice(eq + 1).trim());
    }
    return {
      status: response.status,
      body,
      cookies,
      rawSetCookie,
      location: response.headers.get("location") ?? undefined,
    };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
