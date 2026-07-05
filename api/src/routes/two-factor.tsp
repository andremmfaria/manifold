import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/auth.tsp";
import "../models/two-factor.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/**
 * Phase I.4 (`.plans/redesign/passkeys-2fa-design.md` §3/§4): TOTP/recovery-codes/WebAuthn
 * operations, mounted alongside (not replacing) `auth.tsp`'s `Auth` interface at the same
 * `/api/v1/auth` prefix -- kept in its own file/interface for readability given `auth.tsp`'s
 * existing size, not a different mount point.
 *
 * Public (4, per §3 -- extend `PUBLIC_ROUTES` in `middleware/auth.ts` for all 4): `verifyTotp`,
 * `verifyRecoveryCode`, `webauthnAuthenticateOptions`, `webauthnAuthenticateVerify`. These run
 * BEFORE the auth middleware chain -- their caller has, at most, the short-TTL `mfa_token` cookie
 * from a partial login, never a full session.
 *
 * Authenticated: `getTwoFactorStatus`, `enrollTotp`/`confirmTotp`/`disableTotp`,
 * `regenerateRecoveryCodes`, `webauthnRegisterOptions`/`webauthnRegisterVerify`,
 * `listWebauthnCredentials`/`deleteWebauthnCredential`. `StepUpRequest` (re-proving the current
 * password) gates every operation that changes what can authenticate the account going forward.
 */
@tag("TwoFactor")
@route("/api/v1/auth")
interface TwoFactor {
  @get
  @route("/2fa/status")
  @operationId("getTwoFactorStatus")
  getTwoFactorStatus(): TwoFactorStatusResponse | AuthErrors;

  @post
  @route("/2fa/totp/enroll")
  @operationId("enrollTotp")
  enrollTotp(
    @body body: StepUpRequest,
  ): TotpEnrollResponse | AuthErrors | ConflictError | UnprocessableEntityError;

  @post
  @route("/2fa/totp/confirm")
  @operationId("confirmTotp")
  confirmTotp(
    @body body: TotpVerifyRequest,
  ): RecoveryCodesResponse | AuthErrors | NotFoundError | UnprocessableEntityError;

  @delete
  @route("/2fa/totp")
  @operationId("disableTotp")
  disableTotp(@body body: StepUpRequest): {
    @statusCode statusCode: 204;
  } | AuthErrors | UnprocessableEntityError;

  @post
  @route("/2fa/recovery-codes/regenerate")
  @operationId("regenerateRecoveryCodes")
  regenerateRecoveryCodes(
    @body body: StepUpRequest,
  ): RecoveryCodesResponse | AuthErrors | UnprocessableEntityError;

  /** PUBLIC (see this file's top doc comment). Validates a TOTP code against the `mfa_token`
   * cookie's user; on success, issues a full session (same cookies `login` sets) and clears the
   * `mfa_token`. */
  @post
  @route("/2fa/verify")
  @operationId("verifyTotp")
  verifyTotp(
    @body body: TotpVerifyRequest,
  ): TokenResponse | UnauthorizedError | TooManyRequestsError | UnprocessableEntityError;

  /** PUBLIC. Same session-issuance behavior as `verifyTotp`, via a single-use recovery code
   * instead of a TOTP code. */
  @post
  @route("/2fa/recovery")
  @operationId("verifyRecoveryCode")
  verifyRecoveryCode(
    @body body: RecoveryCodeRequest,
  ): TokenResponse | UnauthorizedError | TooManyRequestsError | UnprocessableEntityError;

  @post
  @route("/webauthn/register/options")
  @operationId("webauthnRegisterOptions")
  webauthnRegisterOptions(
    @body body: StepUpRequest,
  ): WebauthnCreationOptionsResponse | AuthErrors | ServiceUnavailableError | UnprocessableEntityError;

  @post
  @route("/webauthn/register/verify")
  @operationId("webauthnRegisterVerify")
  webauthnRegisterVerify(
    @body body: WebauthnRegistrationRequest,
  ): WebauthnCredentialResponse | AuthErrors | ServiceUnavailableError | UnprocessableEntityError;

  /** PUBLIC. `username` is optional (passwordless/discoverable path); ignored if an `mfa_token`
   * cookie is present (2nd-factor path, `allowCredentials` comes from the already-identified
   * user instead). */
  @post
  @route("/webauthn/authenticate/options")
  @operationId("webauthnAuthenticateOptions")
  webauthnAuthenticateOptions(
    @body body: WebauthnAuthenticateOptionsRequest,
  ): WebauthnRequestOptionsResponse | ServiceUnavailableError;

  /** PUBLIC. On success, issues a full session -- either completing a 2nd-factor challenge (if
   * `mfa_token` was present) or a standalone passwordless login (if not). */
  @post
  @route("/webauthn/authenticate/verify")
  @operationId("webauthnAuthenticateVerify")
  webauthnAuthenticateVerify(
    @body body: WebauthnAuthenticationRequest,
  ): TokenResponse | UnauthorizedError | TooManyRequestsError | ServiceUnavailableError | UnprocessableEntityError;

  @get
  @route("/webauthn/credentials")
  @operationId("listWebauthnCredentials")
  listWebauthnCredentials(): WebauthnCredentialResponse[] | AuthErrors;

  @delete
  @route("/webauthn/credentials/{credential_id}")
  @operationId("deleteWebauthnCredential")
  deleteWebauthnCredential(@path credential_id: string): {
    @statusCode statusCode: 204;
  } | AuthErrors | NotFoundError;
}
