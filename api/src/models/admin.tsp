import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

model JobInfo {
  name: string;
  cron: string;
}

model JobList {
  jobs: JobInfo[];
}
