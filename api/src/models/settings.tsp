import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

model Settings {
  app_env: string;
  sync_cron: string;
  alarm_eval_cron: string;
  recurrence_detect_cron: string;
  cleanup_cron: string;
  log_level: string;
  access_token_expire_minutes: int32;
  refresh_token_expire_days: int32;
}
