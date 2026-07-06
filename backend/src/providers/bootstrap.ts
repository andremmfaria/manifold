import { registerProvider } from "./registry.js";
import { jsonImportProvider } from "./json-import/index.js";

/** Registers every fully-implemented v0 provider. `truelayer`'s registry
 * entry self-registers in registry.ts (throws NotImplementedError until Milestone 7). */
export function registerV0Providers(): void {
  registerProvider(jsonImportProvider);
}
