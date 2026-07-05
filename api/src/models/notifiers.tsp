import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

/** Ground truth: notifiers/registry.py registers exactly these 4 notifier types. */
enum NotifierType {
  email,
  webhook,
  slack,
  telegram,
}

model Notifier {
  id: string;
  user_id: string;
  name: string;
  type: NotifierType;
  is_enabled: boolean;
  config: Record<unknown>;
  created_at: utcDateTime;
  updated_at: utcDateTime;
}

model NotifierCreateRequest {
  name: string;
  type: NotifierType;
  config: Record<unknown>;
  is_enabled: boolean = true;
}

model NotifierUpdateRequest {
  name?: string;
  config?: Record<unknown>;
  is_enabled?: boolean;
}

model NotifierList {
  items: Notifier[];
  total: int32;
  page: int32;
  page_size: int32;
}

model NotifierTestResponse {
  ok: boolean;
}
