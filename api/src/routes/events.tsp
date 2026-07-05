import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/events.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/events.py, mounted at `/api/v1` (no resource
 * prefix). Not paginated (matches Python). */
@tag("Events")
@route("/api/v1")
interface Events {
  @get
  @route("/events")
  @operationId("listEvents")
  listEvents(): Event[] | AuthErrors;

  @get
  @route("/events/{event_id}")
  @operationId("getEvent")
  getEvent(@path event_id: string): Event | AuthErrors | NotFoundError;
}
