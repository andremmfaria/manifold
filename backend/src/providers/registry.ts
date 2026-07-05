import type { Provider } from "./base.js";
import { TrueLayerProvider } from "./truelayer/adapter.js";
import { JsonProvider } from "./json-provider/adapter.js";

/** Node port of `manifold.providers.registry.ProviderRegistry`. Registrants are factory functions
 *  (`() => Provider`), not classes -- Python's `provider_cls()` instantiation with no constructor
 *  args maps to a zero-arg factory here just as directly, without needing every provider to expose
 *  a uniform constructor signature. */
export class ProviderRegistry {
  private readonly providers = new Map<string, () => Provider>();

  register(providerType: string, factory: () => Provider): void {
    this.providers.set(providerType, factory);
  }

  get(providerType: string): Provider {
    const factory = this.providers.get(providerType);
    if (factory === undefined) {
      throw new Error(`provider '${providerType}' not registered`);
    }
    return factory();
  }

  listTypes(): string[] {
    return [...this.providers.keys()].sort();
  }
}

export const registry = new ProviderRegistry();

let registered = false;

/** Node port of `manifold.providers.registry.register_all` -- idempotent, matching Python's
 *  dict-keyed `register()` (registering the same type twice is a harmless overwrite there); this
 *  port short-circuits after the first call for the same reason `register_all` is cheap to call
 *  from every request handler in Python (`list_providers`, `create_connection`, ...). */
export function registerAllProviders(): void {
  if (registered) {
    return;
  }
  registered = true;
  registry.register("truelayer", () => new TrueLayerProvider());
  registry.register("json", () => new JsonProvider());
}
