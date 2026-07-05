import assert from "node:assert/strict";
import test from "node:test";

import { makeOrm, buildApp, request, makeUser } from "./test-helpers.js";

/**
 * Phase F1 acceptance: "`express-openapi-validator` rejects any request to a route not defined in
 * the contract (404/405 as appropriate) -- verified with a deliberately-added undefined-route
 * test." Exercised against the REAL, fully-wired app (not a synthetic one), so this also proves
 * the validator runs before any handler in `app.ts`'s route table could otherwise catch it.
 */

test("a path with no matching contract operation at all -> 404, not a route-specific handler", async () => {
  const orm = await makeOrm();
  try {
    const app = buildApp(orm);
    const res = await request(app, { method: "GET", path: "/api/v1/this-resource-does-not-exist" });
    assert.equal(res.status, 404);
  } finally {
    await orm.close();
  }
});

test("a defined path with an undefined method -> 405", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    void user;
    const app = buildApp(orm);
    // GET /api/v1/auth/login is not defined -- only POST is.
    const res = await request(app, { method: "GET", path: "/api/v1/auth/login" });
    assert.equal(res.status, 405);
  } finally {
    await orm.close();
  }
});
