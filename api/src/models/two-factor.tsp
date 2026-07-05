import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

/**
 * Phase I.4 (`.plans/redesign/passkeys-2fa-design.md` §4): TOTP/recovery-codes/WebAuthn models.
 * No Python equivalent -- entirely net-new. WebAuthn option/assertion payloads are modeled as
 * `unknown` (opaque, browser-generated W3C-spec JSON, per the design doc's own instruction not to
 * re-model them field-by-field) -- the frontend passes them through untouched between
 * `@simplewebauthn/browser` and this contract.
 *
 * DEVIATION FROM THE DESIGN DOC'S EXACT MODEL LIST (flagged, not silent): every WebAuthn
 * options/verify pair below carries an explicit `challenge_id`, which §4's model list does not
 * enumerate. This is a necessary wire-protocol detail the doc's `unknown`-opaque framing didn't
 * resolve: this backend is stateless/JWT-based (no server-side HTTP session), so the
 * options-generation call and the later verify call need SOME way to correlate a specific
 * in-flight ceremony's persisted challenge row (`webauthn_challenges`, single-use, §2) with the
 * specific verify request that consumes it. A signed cookie carrying the challenge would work too,
 * but an explicit id round-tripped by the client is simpler and makes the correlation visible in
 * the contract rather than hidden in cookie plumbing. Purely additive to the doc's shape.
 */

model TotpVerifyRequest {
  code: string;
}

model RecoveryCodeRequest {
  recovery_code: string;
}

/** Step-up gate for security-sensitive 2FA management operations (enroll/disable TOTP, register a
 * new passkey, regenerate recovery codes) -- re-proves the current password even though the
 * caller already holds a valid session, since these operations change what can authenticate the
 * account going forward. */
model StepUpRequest {
  current_password: string;
}

model WebauthnAuthenticateOptionsRequest {
  /** Optional hint narrowing `allowCredentials` for non-resident-key hardware in the passwordless
   * flow. Never used to reveal account existence: an unresolvable username is treated identically
   * to no username at all (generic discoverable options). Ignored entirely when an `mfa_token`
   * cookie is present (that flow's `allowCredentials` comes from the already-identified user). */
  username?: string;
}

model WebauthnRequestOptionsResponse {
  /** `PublicKeyCredentialRequestOptionsJSON`, passed to `@simplewebauthn/browser`'s
   * `startAuthentication()` untouched. */
  public_key: unknown;
  challenge_id: string;
}

model WebauthnCreationOptionsResponse {
  /** `PublicKeyCredentialCreationOptionsJSON`, passed to `@simplewebauthn/browser`'s
   * `startRegistration()` untouched. */
  public_key: unknown;
  challenge_id: string;
}

model WebauthnAuthenticationRequest {
  challenge_id: string;
  /** `AuthenticationResponseJSON`, the verbatim return value of `startAuthentication()`. */
  credential: unknown;
}

model WebauthnRegistrationRequest {
  challenge_id: string;
  /** `RegistrationResponseJSON`, the verbatim return value of `startRegistration()`. */
  credential: unknown;
  /** User-supplied device nickname, e.g. "YubiKey 5C". */
  label?: string;
}

/** Returned by `login` in place of `TokenResponse` when `is2faEnabled` -- no access/refresh/
 * device cookie is issued (the sole downgrade guard, §3), only the short-TTL `mfa_token` cookie. */
model MfaChallengeResponse {
  mfa_required: true;
  /** Methods available to satisfy the challenge, e.g. `["totp", "webauthn", "recovery_code"]`. */
  methods: string[];
}

model TotpEnrollResponse {
  otpauth_uri: string;
  /** Base32 secret, shown alongside the QR code for manual entry. */
  secret: string;
}

/** Shown exactly ONCE -- at `confirmTotp` or `regenerateRecoveryCodes` time. Never retrievable
 * again afterward (only `codeHash` is stored server-side). */
model RecoveryCodesResponse {
  recovery_codes: string[];
}

model TwoFactorStatusResponse {
  totp_enabled: boolean;
  webauthn_enabled: boolean;
  webauthn_credential_count: int32;
  recovery_codes_remaining: int32;
}

model WebauthnCredentialResponse {
  id: string;
  label?: string;
  device_type?: string;
  backed_up: boolean;
  created_at: utcDateTime;
  last_used_at?: utcDateTime;
}
