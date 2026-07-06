using Http;
using Rest;

namespace Manifold;

model BootstrapRequest {
  name: string;
  email: string;
  password: string;
}

model LoginRequest {
  email: string;
  password: string;
  remember_me?: boolean;
}

model AuthResult {
  user: User;
  session: Session;
}

model CreateInviteRequest {
  email: string;
}

model AcceptInviteRequest {
  name: string;
  password: string;
}

@route("/auth")
namespace Auth {
  /** Unauthenticated. Succeeds exactly once per instance (system-design.md §6). */
  @post
  @route("/bootstrap")
  op bootstrap(@body body: BootstrapRequest): AuthResult | ConflictError;

  @post
  @route("/login")
  op login(@body body: LoginRequest): AuthResult | UnauthorizedError;

  @post
  @route("/logout")
  op logout(): {
    @statusCode statusCode: 204;
  };

  /** Admin-only. Returns a shareable accept link (no SMTP in v0). */
  @post
  @route("/invites")
  op createInvite(@body body: CreateInviteRequest): Invite | ForbiddenError;

  @post
  @route("/invites/{token}/accept")
  op acceptInvite(
    @path token: string,
    @body body: AcceptInviteRequest,
  ): AuthResult | NotFoundError | ConflictError;
}
