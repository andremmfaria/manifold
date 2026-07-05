import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

model MergeRequest {
  /** Must contain at least 2 entries — all accounts must share one owner (in the caller's
   * accessible scope). */
  account_ids: string[];
}

model MergeResponse {
  identity_id: string;
  account_ids: string[];
}

model UnmergeRequest {
  account_id: string;
}

model UnmergeResponse {
  /** Human-readable caveat describing any best-effort limitation of the unmerge (e.g. bridge
   * accounts that could not be peeled apart). */
  caveat: string;
}

model SuggestionItem {
  account_a_id: string;
  account_b_id: string;
  score: float64;
  reasons: string[];
}

model SuggestionsResponse {
  suggestions: SuggestionItem[];
  /** Always `false` until Phase-6 read-time identity aggregation ships
   * (`IDENTITY_AGGREGATION_ENABLED` is a hard-coded `False` in the Python source today). */
  aggregated: boolean = false;
}

model DismissSuggestionRequest {
  account_a_id: string;
  account_b_id: string;
  write_do_not_merge: boolean = true;
}

model DismissSuggestionResponse {
  dismissed: boolean;
}

model IdentityMember {
  id: string;
  user_id: string;
  provider_account_id: string;
  account_type: string;
  currency: string;
  display_name?: string;
  identity_id?: string;
  created_at: utcDateTime;
}

model Identity {
  id: string;
  user_id: string;
  origin: "auto" | "manual";
  master_account_id?: string;
  merged_into?: string;
  merged_at?: utcDateTime;
  created_at: utcDateTime;
  updated_at: utcDateTime;
  members: IdentityMember[];
  aggregated: boolean = false;
}
