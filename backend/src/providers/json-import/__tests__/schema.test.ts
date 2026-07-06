import { describe, expect, it } from "vitest";
import { validateJsonImportPayload } from "../schema.js";

function validPayload() {
  return {
    accounts: [{ external_id: "acc-1", name: "Current", type: "current", currency: "GBP" }],
    transactions: [
      {
        external_id: "tx-1",
        account_external_id: "acc-1",
        posted_at: "2026-07-01T00:00:00.000Z",
        merchant: "Tesco",
        description: "Groceries",
        amount: -12.5,
        currency: "GBP",
        category: "groceries",
        status: "SETTLED",
      },
    ],
  };
}

describe("validateJsonImportPayload", () => {
  it("accepts a well-formed payload", () => {
    const result = validateJsonImportPayload(validPayload());
    expect(result.valid).toBe(true);
  });

  it("rejects a bad currency code", () => {
    const payload = validPayload();
    payload.transactions[0]!.currency = "gbp"; // lowercase, must be [A-Z]{3}
    const result = validateJsonImportPayload(payload);
    expect(result.valid).toBe(false);
  });

  it("rejects a non-finite amount", () => {
    const payload = validPayload() as unknown as { transactions: { amount: unknown }[] };
    payload.transactions[0]!.amount = Number.POSITIVE_INFINITY;
    const result = validateJsonImportPayload(payload);
    expect(result.valid).toBe(false);
  });

  it("rejects an amount over the 1e12 bound", () => {
    const payload = validPayload();
    payload.transactions[0]!.amount = 2e12;
    const result = validateJsonImportPayload(payload);
    expect(result.valid).toBe(false);
  });

  it("rejects an oversized merchant field (>500 chars)", () => {
    const payload = validPayload();
    payload.transactions[0]!.merchant = "M".repeat(501);
    const result = validateJsonImportPayload(payload);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors.length).toBeGreaterThan(0);
    }
  });

  it("rejects an invalid status enum value", () => {
    const payload = validPayload() as unknown as { transactions: { status: unknown }[] };
    payload.transactions[0]!.status = "CANCELLED";
    const result = validateJsonImportPayload(payload);
    expect(result.valid).toBe(false);
  });

  it("rejects additional unknown properties", () => {
    const payload = validPayload() as Record<string, unknown>;
    payload.unexpected_field = "nope";
    const result = validateJsonImportPayload(payload);
    expect(result.valid).toBe(false);
  });

  it("rejects a missing required field", () => {
    const payload = validPayload();
    // @ts-expect-error deliberately malformed for the test
    delete payload.transactions[0]!.posted_at;
    const result = validateJsonImportPayload(payload);
    expect(result.valid).toBe(false);
  });
});
