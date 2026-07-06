/**
 * Single shared accessible-scope resolver (system-design.md §7) — every v0
 * data route (`accounts`, `transactions`, `connections`) calls this one
 * function, never bespoke per-route authorization logic. Before v2, the
 * `AccessGrant` table has no rows (it doesn't even exist yet — creating it
 * now would be v2 scope creep), so this always resolves to "owner only."
 * The code path exists from v0 so v2 (real peer-delegation) is additive,
 * not a rewrite.
 */
export type ResourceGroup = "accounts" | "transactions" | "connections";
export type ScopeAction = "read" | "write";

export interface ResolvedScope {
  ownerIds: string[];
  level: "R" | "RW";
}

export interface ScopeActor {
  id: string;
}

export function resolveScope(
  actor: ScopeActor,
  _resourceGroup: ResourceGroup,
  _action: ScopeAction,
): ResolvedScope {
  return { ownerIds: [actor.id], level: "RW" };
}
