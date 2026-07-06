import { describe, expect, it } from "vitest";
import { tableSpecs } from "../tables.js";

// The v0 table set is a binding scope boundary (system-design.md §2's
// "Out of Scope" list, restated in the v0 plan): no v1+ table may ever
// appear here, not even as a dormant/unused definition.
const V0_TABLE_NAMES = [
  "user",
  "session",
  "invite",
  "connection",
  "sync_run",
  "account",
  "provider_account_link",
  "balance_snapshot",
  "transaction",
  "instance_settings",
];

const FORBIDDEN_V1_PLUS_TABLES = [
  "alarm",
  "alarm_event",
  "notifier",
  "notification_delivery",
  "card",
  "direct_debit",
  "standing_order",
  "access_grant",
  "passkey_credential",
  "totp_credential",
  "merge_suggestion",
  "fx_rate",
];

describe("drizzle shared table spec (Assumption 6)", () => {
  it("defines exactly the 10 v0 tables, no more, no less", () => {
    const names = tableSpecs.map((t) => t.name).sort();
    expect(names).toEqual([...V0_TABLE_NAMES].sort());
  });

  it("never defines a v1+ table, not even dormant", () => {
    const names = new Set(tableSpecs.map((t) => t.name));
    for (const forbidden of FORBIDDEN_V1_PLUS_TABLES) {
      expect(names.has(forbidden)).toBe(false);
    }
  });

  it("never uses a native JSON column type (system-design.md §4 cross-dialect rule)", () => {
    for (const table of tableSpecs) {
      for (const col of table.columns) {
        expect(col.type).not.toBe("json");
      }
    }
  });

  it("every foreign key references a table that exists in the spec", () => {
    const names = new Set(tableSpecs.map((t) => t.name));
    for (const table of tableSpecs) {
      for (const col of table.columns) {
        if (col.references) {
          expect(names.has(col.references.table)).toBe(true);
        }
      }
    }
  });

  it("user carries the per-user DEK envelope (Assumption 8)", () => {
    const user = tableSpecs.find((t) => t.name === "user");
    const colNames = user?.columns.map((c) => c.name) ?? [];
    expect(colNames).toContain("dek_ciphertext");
    expect(colNames).toContain("dek_wrap_version");
  });

  it("instance_settings carries the race-safe bootstrap gate (Assumption 7)", () => {
    const settings = tableSpecs.find((t) => t.name === "instance_settings");
    const colNames = settings?.columns.map((c) => c.name) ?? [];
    expect(colNames).toContain("bootstrapped_at");
  });

  it("transaction has a compound unique constraint on (account_id, provider_ref) for sync idempotency", () => {
    const transaction = tableSpecs.find((t) => t.name === "transaction");
    const hasUnique = (transaction?.uniqueConstraints ?? []).some(
      (uq) => uq.columns.includes("account_id") && uq.columns.includes("provider_ref"),
    );
    expect(hasUnique).toBe(true);
  });
});
