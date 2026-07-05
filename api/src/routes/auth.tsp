import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/auth.tsp";
import "../models/two-factor.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/auth.py, mounted at `/api/v1/auth` (main.py).
 * Session/refresh/device state travels via httponly cookies (`access_token`, `refresh_token`,
 * `device_binding`) set by the server on login/refresh — not modeled as explicit request
 * parameters here since the browser manages them transparently, same as the Python client. */
@tag("Auth")
@route("/api/v1/auth")
interface Auth {
  /** Phase I.4 (`.plans/redesign/passkeys-2fa-design.md` §3): when `is2faEnabled` for the
   * resolved user, returns `MfaChallengeResponse` instead of `TokenResponse` -- NO access/
   * refresh/device cookie is issued in that case, only the short-TTL `mfa_token` cookie (the sole
   * downgrade guard: a caller who only proved the password can never reach a full session without
   * also completing a 2nd factor via `TwoFactor`'s `verifyTotp`/`verifyRecoveryCode`/
   * `webauthnAuthenticateVerify`). Both response shapes share the 200 status code; callers
   * discriminate on the presence of `mfa_required`. */
  @post
  @route("/login")
  @operationId("login")
  login(
    @body body: LoginRequest,
  ): TokenResponse | MfaChallengeResponse | UnauthorizedError | UnprocessableEntityError;

  @post
  @route("/logout")
  @operationId("logout")
  logout(): {
    @statusCode statusCode: 204;
  };

  @post
  @route("/refresh")
  @operationId("refreshSession")
  refreshSession(): TokenResponse | UnauthorizedError;

  @get
  @route("/me")
  @operationId("getMe")
  getMe(): MeResponse | UnauthorizedError;

  /** Phase I.1 (plan §9 item 1): self-service profile update (name/email). Password changes stay
   * on the existing dedicated `/me/password` endpoint below; this one never touches credentials
   * or admin-only fields (is_superadmin/is_active/must_change_password). */
  @patch
  @route("/me")
  @operationId("updateMe")
  updateMe(
    @body body: SelfProfileUpdateRequest,
  ): MeResponse | UnauthorizedError | ConflictError | UnprocessableEntityError;

  @post
  @route("/heartbeat")
  @operationId("heartbeat")
  heartbeat(): HeartbeatResponse | AuthErrors;

  /** Extends the idle timer by a FIXED 600s from now, regardless of the configured
   * session-settings idle_ttl_seconds — unlike heartbeat, which resets to the configured TTL. */
  @post
  @route("/extend")
  @operationId("extendSession")
  extendSession(): HeartbeatResponse | AuthErrors;

  @patch
  @route("/me/password")
  @operationId("changePassword")
  changePassword(@body body: ChangePasswordRequest): {
    @statusCode statusCode: 204;
  } | UnauthorizedError | UnprocessableEntityError;

  @get
  @route("/sessions")
  @operationId("listSessions")
  listSessions(): SessionResponse[] | AuthErrors;

  @delete
  @route("/sessions/{session_id}")
  @operationId("revokeSession")
  revokeSession(@path session_id: string): {
    @statusCode statusCode: 204;
  } | AuthErrors | NotFoundError;

  @post
  @route("/sessions/revoke-others")
  @operationId("revokeOtherSessions")
  revokeOtherSessions(): {
    @statusCode statusCode: 204;
  } | AuthErrors;

  /** Phase I.12 (plan §9 item 12): completes the email-invite flow. PUBLIC route -- no auth
   * cookie exists yet (see middleware/auth.ts's PUBLIC_ROUTES, which this addition extends). */
  @post
  @route("/accept-invite")
  @operationId("acceptInvite")
  acceptInvite(@body body: AcceptInviteRequest): {
    @statusCode statusCode: 204;
  } | UnauthorizedError | UnprocessableEntityError;
}
