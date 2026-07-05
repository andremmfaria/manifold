/**
 * Node port of the JWT-verification half of `deps.py` (`_decode_access_token` /
 * `get_current_session_by_sid`'s inline decode). Signing (`auth.py::_issue_access_token`) is
 * Phase F2.1's job -- F0 only owns verification, per plan §8 Phase F0 task 1 ("JWT bearer
 * verification (jose, HKDF-derived key from Phase B)"). Both sides MUST use the same
 * `jwtSigningKey` HKDF derivation (`crypto/encryption.ts`, Phase B-verified) so a token minted by
 * F2's signer verifies here byte-for-byte identically to Python's `jwt.decode(..., algorithms=
 * ["HS256"])`.
 */
import { SignJWT, jwtVerify } from "jose";

/** Mirrors the claim set `auth.py::_issue_access_token` puts on the token: `sub`, `sid`, `exp`,
 *  plus `is_superadmin` (Phase I.5 -- replaces the legacy `role` string claim; nothing in this
 *  codebase ever reads the claim back for an authorization decision, checked directly against
 *  `middleware/auth.ts` -- every request re-loads `req.authUser` fresh from the DB, so this is
 *  informational only, safe to rename during the I.5 reshape). `jose`'s `JWTPayload` types these
 *  as `unknown` by default; this project always controls both signer and verifier, so a direct
 *  cast (not a runtime schema validator) is used, same as Python's own untyped `dict` payload. */
export interface AccessTokenClaims {
  sub: string;
  is_superadmin: boolean;
  sid?: string;
  exp: number;
  [key: string]: unknown;
}

/**
 * Verifies an HS256-signed access token against the HKDF-derived JWT signing key. Throws on any
 * failure (bad signature, expired, malformed) -- callers map that to a 401, matching Python's
 * blanket `except JWTError` in `_decode_access_token` (which does not distinguish expired from
 * malformed; neither does this).
 */
export async function verifyAccessToken(token: string, jwtKey: Buffer): Promise<AccessTokenClaims> {
  const { payload } = await jwtVerify(token, jwtKey, { algorithms: ["HS256"] });
  return payload as unknown as AccessTokenClaims;
}

/**
 * Node port of `auth.py::_issue_access_token`. Phase F2.1's job (this module previously only
 * verified -- see the file's top doc comment). Claims: `sub` (user id), `is_superadmin`
 * (Phase I.5), `sid` (session id), `exp` (absolute expiry, seconds since epoch). `jose`'s
 * `SignJWT` computes `exp` from `setExpirationTime`, given either a relative string or an
 * absolute numeric (seconds) value -- an absolute epoch-seconds number is passed here so the exact
 * `expiresInSeconds`-from-now math stays in this function, not spread across callers.
 */
export async function issueAccessToken(
  claims: { sub: string; isSuperadmin: boolean; sid: string },
  jwtKey: Buffer,
  expiresInSeconds: number,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ sub: claims.sub, is_superadmin: claims.isSuperadmin, sid: claims.sid })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime(now + expiresInSeconds)
    .sign(jwtKey);
}
