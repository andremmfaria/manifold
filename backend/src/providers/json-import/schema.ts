import { Ajv, type JSONSchemaType } from "ajv";
import { createRequire } from "node:module";

// Both workarounds below sidestep a real TypeScript/NodeNext default-export
// interop quirk with these two packages (verified in isolation — the named
// `{ Ajv }` import resolves cleanly where `import Ajv from "ajv"` reports a
// spurious "not constructable" error; ajv-formats has no named alternative,
// so its default export is loaded via `createRequire` instead, which
// bypasses the ESM-default-interop type resolution that's misfiring).
const require = createRequire(import.meta.url);
const addFormats = require("ajv-formats") as typeof import("ajv-formats").default;

/**
 * Manifold's normalized JSON-import transaction schema (v0 plan
 * Assumption 9 — no real-world sample was available; these bounds are
 * placeholders subject to revision once real import data is seen).
 * Validated with `ajv` before any encryption/write (system-design.md §9's
 * untrusted-external-content risk).
 */
export interface ImportAccount {
  external_id: string;
  name: string;
  type: "current" | "savings" | "credit";
  currency: string;
}

export interface ImportTransaction {
  external_id: string;
  account_external_id: string;
  posted_at: string;
  merchant: string;
  description: string;
  amount: number;
  currency: string;
  category?: string;
  status: "PENDING" | "SETTLED";
}

export interface JsonImportPayload {
  accounts: ImportAccount[];
  transactions: ImportTransaction[];
}

const accountSchema: JSONSchemaType<ImportAccount> = {
  type: "object",
  properties: {
    external_id: { type: "string", minLength: 1, maxLength: 255 },
    name: { type: "string", minLength: 1, maxLength: 255 },
    type: { type: "string", enum: ["current", "savings", "credit"] },
    currency: { type: "string", pattern: "^[A-Z]{3}$" },
  },
  required: ["external_id", "name", "type", "currency"],
  additionalProperties: false,
};

const transactionSchema: JSONSchemaType<ImportTransaction> = {
  type: "object",
  properties: {
    external_id: { type: "string", minLength: 1, maxLength: 255 },
    account_external_id: { type: "string", minLength: 1, maxLength: 255 },
    posted_at: { type: "string", format: "date-time" },
    merchant: { type: "string", maxLength: 500 },
    description: { type: "string", maxLength: 500 },
    amount: { type: "number", minimum: -1e12, maximum: 1e12 },
    currency: { type: "string", pattern: "^[A-Z]{3}$" },
    category: { type: "string", maxLength: 100, nullable: true },
    status: { type: "string", enum: ["PENDING", "SETTLED"] },
  },
  required: [
    "external_id",
    "account_external_id",
    "posted_at",
    "merchant",
    "description",
    "amount",
    "currency",
    "status",
  ],
  additionalProperties: false,
};

const payloadSchema: JSONSchemaType<JsonImportPayload> = {
  type: "object",
  properties: {
    accounts: { type: "array", items: accountSchema },
    transactions: { type: "array", items: transactionSchema },
  },
  required: ["accounts", "transactions"],
  additionalProperties: false,
};

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const validateFn = ajv.compile(payloadSchema);

export interface ValidationFailure {
  field: string;
  message: string;
}

export type ValidationOutcome =
  { valid: true; payload: JsonImportPayload } | { valid: false; errors: ValidationFailure[] };

/** Reject with field-level errors before any encryption/write (system-design.md §9). */
export function validateJsonImportPayload(input: unknown): ValidationOutcome {
  if (validateFn(input)) {
    return { valid: true, payload: input };
  }
  const errors: ValidationFailure[] = (validateFn.errors ?? []).map((e) => ({
    field: e.instancePath || e.schemaPath,
    message: e.message ?? "invalid",
  }));
  return { valid: false, errors };
}

/** HTTP-layer size ceiling — rejected before any JSON parsing is attempted. */
export const MAX_IMPORT_PAYLOAD_BYTES = 10 * 1024 * 1024; // 10MB
