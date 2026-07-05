import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/identities.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/identities.py, mounted at `/api/v1/identities`. */
@tag("Identities")
@route("/api/v1/identities")
interface Identities {
  @post
  @route("/merge")
  @operationId("mergeIdentities")
  mergeIdentities(
    @body body: MergeRequest
  ): MergeResponse | AuthErrors | NotFoundError | UnprocessableEntityError;

  @post
  @route("/unmerge")
  @operationId("unmergeIdentity")
  unmergeIdentity(
    @body body: UnmergeRequest
  ): UnmergeResponse | AuthErrors | NotFoundError | UnprocessableEntityError;

  @get
  @route("/suggestions")
  @operationId("getIdentitySuggestions")
  getIdentitySuggestions(): SuggestionsResponse | AuthErrors;

  @post
  @route("/suggestions/dismiss")
  @operationId("dismissSuggestion")
  dismissSuggestion(
    @body body: DismissSuggestionRequest
  ): DismissSuggestionResponse | AuthErrors | NotFoundError | UnprocessableEntityError;

  @get
  @route("/{identity_id}")
  @operationId("getIdentity")
  getIdentity(@path identity_id: string): Identity | AuthErrors | NotFoundError;
}
