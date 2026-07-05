import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/recurrence-profiles.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/recurrence_profiles.py, mounted at
 * `/api/v1/recurrence-profiles`. 403s for superadmin callers (`forbidden`), same as alarms. */
@tag("RecurrenceProfiles")
@route("/api/v1/recurrence-profiles")
interface RecurrenceProfiles {
  @get
  @operationId("listRecurrenceProfiles")
  listRecurrenceProfiles(
    @query @minValue(1) page?: int32 = 1,
    @query @minValue(1) @maxValue(100) page_size?: int32 = 50
  ): RecurrenceProfileList | AuthErrors | UnprocessableEntityError;

  @get
  @route("/{profile_id}")
  @operationId("getRecurrenceProfile")
  getRecurrenceProfile(
    @path profile_id: string
  ): RecurrenceProfile | AuthErrors | NotFoundError;
}
