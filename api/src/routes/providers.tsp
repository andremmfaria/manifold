import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/providers.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/providers.py, mounted at `/api/v1/providers`. */
@tag("Providers")
@route("/api/v1/providers")
interface Providers {
  @get
  @operationId("listProviders")
  listProviders(): ProviderTypeResponse[] | AuthErrors;

  /** Unauthenticated OAuth redirect target — the caller's identity is resolved server-side
   * from the `state` row's stored `user_id` (set at `oauth/start` time), never trusted from
   * the redirect itself. */
  @get
  @route("/{provider_type}/callback")
  @operationId("providerCallback")
  providerCallback(
    @path provider_type: string,
    @query code: string,
    @query state: string
  ): ProviderCallbackResponse | BadRequestError | NotFoundError | UnprocessableEntityError;
}
