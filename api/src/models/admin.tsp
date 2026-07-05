import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

/** Phase I.9 (plan §9 item 9) added `last_run_at`/`last_status`/`last_error` -- no Python
 * equivalent existed (api/admin.py::list_admin_jobs only ever reflected static cron config).
 * Absent (no row yet) means the job has never run since this tracking was added. */
model JobInfo {
  name: string;
  cron: string;
  last_run_at?: utcDateTime;
  /** "success" | "failure", absent if never run. */
  last_status?: string;
  last_error?: string;
}

model JobList {
  jobs: JobInfo[];
}
