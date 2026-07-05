import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/users.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/users.py, mounted at `/api/v1/users`. All operations
 * require superadmin EXCEPT lookup + the self-service access-grant endpoints, which any
 * authenticated user may call for their own account (deps.get_current_user).
 *
 * CONTRACT DECISION (plan §8 Phase D, not one of the 4 flagged R-a/R-b/R-c/C-11 extensions —
 * this replaces Python's actual path shapes per the FE↔BE audit, slice-1 F3):
 *   Python serves `GET /users/by-username/{username}`, `GET/POST /users/me/access`,
 *   `DELETE /users/me/access/{grant_id}`. This contract instead serves
 *   `GET /users/lookup?username=`, `GET/POST /users/{user_id}/access-grants`,
 *   `DELETE /users/access-grants/{id}` — the shapes the FE already assumed (audit finding).
 *   `{user_id}` on the access-grants paths must equal the caller's own id (self-service only,
 *   same as Python's current-user-scoped behavior) — a mismatched user_id is a 403, not a
 *   window into another user's grants.
 */
@tag("Users")
@route("/api/v1/users")
interface Users {
  @get
  @operationId("listUsers")
  listUsers(): User[] | AuthErrors;

  @post
  @operationId("createUser")
  createUser(@body body: UserCreateRequest): {
    @statusCode statusCode: 201;
    @body body: User;
  } | AuthErrors | ConflictError | UnprocessableEntityError;

  @get
  @route("/lookup")
  @operationId("lookupUserByUsername")
  lookupUserByUsername(
    @query username: string
  ): UserLookupResponse | AuthErrors | NotFoundError;

  @get
  @route("/{user_id}")
  @operationId("getUser")
  getUser(@path user_id: string): User | AuthErrors | NotFoundError;

  @patch
  @route("/{user_id}")
  @operationId("updateUser")
  updateUser(
    @path user_id: string,
    @body body: UserUpdateRequest
  ): User | AuthErrors | NotFoundError | ConflictError | UnprocessableEntityError;

  @delete
  @route("/{user_id}")
  @operationId("deleteUser")
  deleteUser(@path user_id: string): {
    @statusCode statusCode: 204;
  } | AuthErrors | NotFoundError | ConflictError;

  @get
  @route("/{user_id}/access-grants")
  @operationId("listAccessGrants")
  listAccessGrants(
    @path user_id: string
  ): AccessGrantResponse[] | AuthErrors | NotFoundError;

  @post
  @route("/{user_id}/access-grants")
  @operationId("createAccessGrant")
  createAccessGrant(
    @path user_id: string,
    @body body: AccessGrantCreateRequest
  ): {
    @statusCode statusCode: 201;
    @body body: AccessGrantResponse;
  } | AuthErrors | NotFoundError | UnprocessableEntityError;

  @delete
  @route("/access-grants/{grant_id}")
  @operationId("deleteAccessGrant")
  deleteAccessGrant(@path grant_id: string): {
    @statusCode statusCode: 204;
  } | AuthErrors | NotFoundError;
}

