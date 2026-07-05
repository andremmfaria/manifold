import assert from "node:assert/strict";
import test from "node:test";

import { makeOrm, buildApp, request } from "./test-helpers.js";

test("health: GET /health is public (no auth) and probes the DB", async () => {
  const orm = await makeOrm();
  try {
    const app = buildApp(orm);
    const res = await request(app, { method: "GET", path: "/health" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: "ok", version: "0.0.0" });
  } finally {
    await orm.close();
  }
});
