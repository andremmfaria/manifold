import assert from "node:assert/strict";
import test from "node:test";

import { makeOrm, makeUser, buildApp } from "./test-helpers.js";
// Cross-package on purpose (Phase G task 2 acceptance): proves the frontend's orval-generated
// hooks -- not a hand-rolled stand-in -- actually work end-to-end against the real backend-node
// app, with the httponly session cookie flowing exactly the way `credentials: 'include'`
// (frontend/src/lib/api-fetch.ts) promises. These are plain generated functions with no
// decorators/JSX, so importing them directly under backend-node's `tsx`-loaded test runner is
// safe (no frontend-specific build step required to exercise them).
import {
  login,
  getMe,
  heartbeat,
  extendSession,
} from "../../../frontend/src/generated/auth/auth.js";

/**
 * Node's global `fetch` (undici) has no cookie jar -- unlike a real browser, it never
 * remembers a `Set-Cookie` response header and resends it on the next request, even with
 * `credentials: 'include'`. This shim restores exactly that (and only that) browser behavior for
 * the duration of the test, so `getMe()` below can prove the generated hook's cookie really does
 * round-trip -- without the test itself reaching into the response and manually attaching a
 * `Cookie` header to the next call, which would just be testing the shim, not the product code.
 */
function installBrowserLikeCookieJar(origin: string) {
  const realFetch = globalThis.fetch;
  const jar = new Map<string, string>();
  // `RequestCredentials` is a DOM-lib type not in scope under backend-node's own tsconfig
  // ("lib": ["ES2022"], no "DOM") -- this file is excluded from the tsc typecheck pass entirely
  // (see tsconfig.check.json) since it's cross-package by design, but avoid depending on an
  // ambient DOM type here anyway so it stays self-contained if that ever changes.
  const seenCredentials: (RequestInit["credentials"] | undefined)[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = typeof input === "string" ? input : input.toString();
    const url = path.startsWith("http") ? path : `${origin}${path}`;
    seenCredentials.push(init?.credentials);
    const headers = new Headers(init?.headers);
    if (jar.size > 0) {
      headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    }
    const response = await realFetch(url, { ...init, headers });
    for (const line of response.headers.getSetCookie?.() ?? []) {
      const pair = line.split(";")[0] ?? "";
      const eq = pair.indexOf("=");
      if (eq !== -1) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    return response;
  }) as typeof fetch;

  return {
    seenCredentials,
    clearJar: () => jar.clear(),
    restore: () => {
      globalThis.fetch = realFetch;
    },
  };
}

test("generated auth hooks: login sets the session cookie, getMe succeeds via credentials:'include' alone", async () => {
  const orm = await makeOrm();
  const app = buildApp(orm);
  const server = app.listen(0);
  try {
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("failed to bind test server");
    }
    const origin = `http://127.0.0.1:${address.port}`;
    const shim = installBrowserLikeCookieJar(origin);
    try {
      await makeUser(orm, { username: "cookie-e2e", password: "correct horse battery staple" });

      const loginResult = await login({
        username: "cookie-e2e",
        password: "correct horse battery staple",
      });
      assert.equal(loginResult.status, 200);

      // No manual Cookie header anywhere in this call -- the jar shim (standing in for a real
      // browser) is the only thing carrying the session cookie forward.
      const meResult = await getMe();
      assert.equal(meResult.status, 200);
      assert.equal((meResult.data as { username: string }).username, "cookie-e2e");

      assert.ok(
        shim.seenCredentials.every((c) => c === "include"),
        "every generated-hook request must set credentials:'include'",
      );

      // Negative control: without the cookie, the same endpoint is unauthorized -- proving the
      // 200 above depended on the cookie actually arriving, not on some auth bypass.
      shim.clearJar();
      const unauthedMeResult = await getMe();
      assert.equal(unauthedMeResult.status, 401);
    } finally {
      shim.restore();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await orm.close();
  }
});

test("generated auth hooks: SessionTimeoutManager's heartbeat/extendSession call sites hit the real F2.1 endpoints", async () => {
  const orm = await makeOrm();
  const app = buildApp(orm);
  const server = app.listen(0);
  try {
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("failed to bind test server");
    }
    const origin = `http://127.0.0.1:${address.port}`;
    const shim = installBrowserLikeCookieJar(origin);
    try {
      await makeUser(orm, { username: "session-e2e", password: "correct horse battery staple" });
      const loginResult = await login({
        username: "session-e2e",
        password: "correct horse battery staple",
      });
      assert.equal(loginResult.status, 200);

      // SessionTimeoutManager.tsx's heartbeat() call site -- same shape it destructures
      // (res.data.idle_expires_in_seconds / res.data.idle_ttl_seconds).
      const heartbeatResult = await heartbeat();
      assert.equal(heartbeatResult.status, 200);
      assert.ok(Number.isFinite(heartbeatResult.data.idle_expires_in_seconds));
      assert.ok(Number.isFinite(heartbeatResult.data.idle_ttl_seconds));

      // SessionTimeoutManager.tsx's extendSession() call site -- F2.1's fixed 600s extension
      // sets the new deadline (idle_expires_in_seconds), deliberately NOT derived from the
      // configured idle_ttl_seconds policy default (900s, unaffected by this call).
      const extendResult = await extendSession();
      assert.equal(extendResult.status, 200);
      assert.ok(
        extendResult.data.idle_expires_in_seconds > 590 &&
          extendResult.data.idle_expires_in_seconds <= 600,
        `expected ~600s, got ${extendResult.data.idle_expires_in_seconds}`,
      );
      assert.equal(extendResult.data.idle_ttl_seconds, 900);
    } finally {
      shim.restore();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await orm.close();
  }
});
