import type { AppDb } from "../db/index.js";

export class NotImplementedError extends Error {
  constructor(providerId: string) {
    super(`Provider "${providerId}" is registered but not yet implemented.`);
    this.name = "NotImplementedError";
  }
}

export interface SyncContext {
  db: AppDb;
  /** The connection owner's unwrapped DEK — field-encryption happens inside the repo layer, keyed by this. */
  dek: Buffer;
}

export interface SyncOutcome {
  recordsFetched: number;
}

export interface Provider {
  id: string;
  sync(connectionId: string, ctx: SyncContext): Promise<SyncOutcome>;
}

/**
 * Provider registry (system-design.md §4 "Provider scope note" — v0 ships
 * exactly `json_import` (fully implemented) and `truelayer` (registry
 * entry only, real OAuth sync lands Milestone 7). This is an internal
 * registry key, not a UI-visible stub or dormant route — no v1+ MUST NOT
 * violation: the shape exists from v0 so v3's Plaid/GoCardless/Nordigen
 * entries are additive.
 */
const providers = new Map<string, Provider>();

export function registerProvider(provider: Provider): void {
  providers.set(provider.id, provider);
}

export function getProvider(id: string): Provider {
  const provider = providers.get(id);
  if (!provider) throw new Error(`No provider registered for id "${id}"`);
  return provider;
}

registerProvider({
  id: "truelayer",
  async sync() {
    throw new NotImplementedError("truelayer");
  },
});
