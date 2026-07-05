import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTestApp,
  makeOrm,
  makeUser,
  requestJson,
  signTestAccessToken,
} from "./test-helpers.js";

// Port of deps.py::require_superadmin -- gates users/admin/email-settings/session-settings/
// evaluate-now (plan §8 Phase F0 task 4). Exercised here via the dummy /api/v1/users and
// /api/v1/admin/jobs routes.

test("require_superadmin: 403 forbidden for a non-superadmin authenticated user", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { isSuperadmin: false });
    const token = await signTestAccessToken({ sub: user.id, isSuperadmin: user.isSuperadmin });
    const app = buildTestApp(orm);
    const res = await requestJson(app, { method: "GET", path: "/api/v1/users", bearer: token });
    assert.equal(res.status, 403);
    assert.deepEqual(res.body, { detail: { error: "forbidden" } });
  } finally {
    await orm.close();
  }
});

test("require_superadmin: 200 for a superadmin", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { isSuperadmin: true });
    const token = await signTestAccessToken({ sub: user.id, isSuperadmin: user.isSuperadmin });
    const app = buildTestApp(orm);
    const res = await requestJson(app, {
      method: "GET",
      path: "/api/v1/admin/jobs",
      bearer: token,
    });
    assert.equal(res.status, 200);
  } finally {
    await orm.close();
  }
});

test("require_superadmin: 401 (not 403) when unauthenticated -- the auth chain runs first", async () => {
  const orm = await makeOrm();
  try {
    const app = buildTestApp(orm);
    const res = await requestJson(app, { method: "GET", path: "/api/v1/users" });
    assert.equal(res.status, 401);
  } finally {
    await orm.close();
  }
});
