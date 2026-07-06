import { describe, expect, it } from "vitest";
import { resolveScope } from "../grant-scope-resolver.js";

describe("resolveScope (Milestone 3, v0 no-op-until-v2 behavior)", () => {
  it("always resolves to owner-only RW, regardless of resource group or action", () => {
    const actor = { id: "user-a" };
    for (const group of ["accounts", "transactions", "connections"] as const) {
      for (const action of ["read", "write"] as const) {
        expect(resolveScope(actor, group, action)).toEqual({ ownerIds: ["user-a"], level: "RW" });
      }
    }
  });

  it("never includes another user's id — the v2 AccessGrant table doesn't exist yet", () => {
    const scope = resolveScope({ id: "user-a" }, "transactions", "read");
    expect(scope.ownerIds).toEqual(["user-a"]);
    expect(scope.ownerIds).not.toContain("user-b");
  });
});
