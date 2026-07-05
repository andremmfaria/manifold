/**
 * Phase I.12 (plan §9 item 12): email-invite flow domain logic. No Python source to port from
 * (verified: no invite/signup-token concept anywhere in `backend-python-legacy/src/manifold/`).
 * See `entities/invites.ts`'s doc comment for the full design rationale (DEK derivation needs only
 * `SECRET_KEY`, so the invited `User` row is created immediately, not deferred; `isActive: false`
 * reuses the existing login gate instead of a new one; the raw token is hashed before storage,
 * mirroring `RefreshToken`'s own convention).
 */
import { randomBytes } from "node:crypto";

import type { EntityManager } from "@mikro-orm/core";

import { hashToken } from "../auth/session.js";
import { withMasterDek } from "../auth/dek.js";
import { getTransport } from "../email/factory.js";
import { InstanceEmailSettings } from "../entities/instance.js";
import { User } from "../entities/users.js";
import { UserInvite } from "../entities/invites.js";
import { ConflictError, createUser, hashPassword } from "./users.js";

const INVITE_TTL_DAYS = 7;

export class InvalidInviteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidInviteError";
  }
}

export interface CreateInviteInput {
  username: string;
  email: string;
  isSuperadmin?: boolean;
}

export interface CreateInviteResult {
  user: User;
  invite: UserInvite;
  /** The raw, unhashed token -- returned ONLY so the caller can build the invite email/link.
   *  Never persisted; the DB only ever stores its hash (`UserInvite.tokenHash`). */
  rawToken: string;
}

/**
 * Creates the invited `User` row (inactive, unusable random password, `mustChangePassword: true`
 * for when they DO eventually change it post-acceptance) plus a `UserInvite` row carrying the
 * hashed accept-token. Does not send the email itself -- see `sendInviteEmail` -- so the handler
 * can 202 before an email round-trip, matching this codebase's existing "queue-shaped" admin
 * endpoints (though this one sends inline rather than via BullMQ, since Node's email transports
 * are already thin async calls, not the kind of external-API-call-that-should-be-retried work the
 * job queue exists for elsewhere in this codebase).
 */
export async function createInvite(
  em: EntityManager,
  input: CreateInviteInput,
  invitedByUserId: string,
  secretKey: string,
): Promise<CreateInviteResult> {
  const existingEmail = await em.findOne(User, { email: input.email });
  if (existingEmail !== null) {
    throw new ConflictError("email already in use");
  }

  // Unusable placeholder -- a fresh random UUID, hashed the same way a real password would be,
  // never disclosed to anyone. Exists only because `passwordHash` is NOT NULL; login is actually
  // gated by `isActive: false` below, not by this value being unguessable (though it is).
  const placeholderPassword = randomBytes(32).toString("hex");
  const user = await createUser(
    em,
    {
      username: input.username,
      password: placeholderPassword,
      email: input.email,
      isSuperadmin: input.isSuperadmin ?? false,
      mustChangePassword: true,
    },
    secretKey,
  );
  user.isActive = false;

  const rawToken = randomBytes(32).toString("hex");
  const invite = em.create(UserInvite, {
    user,
    invitedBy: em.getReference(User, invitedByUserId),
    tokenHash: hashToken(rawToken),
    expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000),
  });
  await em.flush();

  return { user, invite, rawToken };
}

/**
 * Verifies the raw token, sets the invitee's real password, activates the account, and marks the
 * invite accepted. Throws `InvalidInviteError` (mapped to 401 by the handler, same status family
 * as other credential-shaped failures) for any of: unknown token, already-accepted, expired --
 * deliberately one error shape for all three, so an attacker probing tokens can't distinguish
 * "wrong" from "already used" from "too old".
 */
export async function acceptInvite(
  em: EntityManager,
  rawToken: string,
  newPassword: string,
): Promise<User> {
  const invite = await em.findOne(UserInvite, { tokenHash: hashToken(rawToken) }, {
    populate: ["user"],
  });
  if (invite === null || invite.acceptedAt != null) {
    throw new InvalidInviteError("invalid_or_used_invite");
  }
  if (invite.expiresAt.getTime() < Date.now()) {
    throw new InvalidInviteError("invalid_or_used_invite");
  }

  const user = invite.user;
  user.passwordHash = await hashPassword(newPassword);
  user.isActive = true;
  user.mustChangePassword = false;
  invite.acceptedAt = new Date();
  await em.flush();
  return user;
}

/**
 * Sends the invite email via whatever transport `InstanceEmailSettings` currently has configured
 * (same provider/config resolution as `notifiers/email-notifier.ts::EmailNotifier.send`, minus
 * the suppression check -- an invitee has never had the chance to bounce/complain yet, there is no
 * suppression row to check). Best-effort: failures are the caller's problem to surface (this
 * throws, it does not swallow), but the invite/user rows already exist regardless of email
 * delivery success -- an admin can always resend by re-triggering this function with the same
 * invite's token if delivery failed transiently.
 */
export async function sendInviteEmail(
  secretKey: string,
  em: EntityManager,
  params: { toAddress: string; username: string; inviteUrl: string },
): Promise<void> {
  const { provider, transportConfig, fromAddress } = await withMasterDek(secretKey, async () => {
    const row = await em.findOne(InstanceEmailSettings, { id: "default" });
    if (row !== null) {
      return {
        provider: row.provider,
        transportConfig: (row.config as Record<string, unknown>) ?? {},
        fromAddress: row.fromAddress || process.env.SMTP_FROM_ADDRESS || null,
      };
    }
    return {
      provider: "smtp",
      transportConfig: {
        host: process.env.SMTP_HOST ?? "",
        port: Number(process.env.SMTP_PORT ?? 587),
        use_tls: (process.env.SMTP_USE_TLS ?? "true").toLowerCase() !== "false",
        username: process.env.SMTP_USER ?? "",
        password: process.env.SMTP_PASSWORD ?? "",
      },
      fromAddress: process.env.SMTP_FROM_ADDRESS || null,
    };
  });

  const transport = getTransport(provider, transportConfig);
  await transport.send({
    to: [params.toAddress],
    subject: "You've been invited to Manifold",
    htmlBody: `<p>Hi ${escapeHtml(params.username)},</p><p>You've been invited to Manifold. Click below to set your password and get started:</p><p><a href="${params.inviteUrl}">${params.inviteUrl}</a></p>`,
    textBody: `Hi ${params.username},\n\nYou've been invited to Manifold. Visit the link below to set your password and get started:\n${params.inviteUrl}`,
    fromAddress: fromAddress ?? undefined,
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
