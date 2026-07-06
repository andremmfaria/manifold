using Http;
using Rest;

namespace Manifold;

model UpdateMeRequest {
  name?: string;
}

@route("/me")
namespace Me {
  @get
  op get(): User | UnauthorizedError;

  @patch
  op update(@body body: UpdateMeRequest): User | UnauthorizedError;

  /** Revoke endpoint only in v0 — the session list/revoke screen is v1. */
  @delete
  @route("/sessions/{id}")
  op revokeSession(@path id: string): {
    @statusCode statusCode: 204;
  } | NotFoundError;
}
