import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

model SessionSettings {
  idle_ttl_seconds: int32;
  updated_at?: utcDateTime;
}

model SessionSettingsUpdateRequest {
  @minValue(600)
  @maxValue(28800)
  idle_ttl_seconds: int32;
}
