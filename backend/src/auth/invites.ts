import { randomBytes, randomUUID, createHash } from "node:crypto";
import * as argon2 from "argon2";
import type { AppDb } from "../db/index.js";
import type { KeyProvider } from "../crypto/key-provider.js";
import { createWrappedDek } from "../crypto/dek.js";
import * as invitesRepo from "../repositories/invites.repo.js";
import { insertUser, type UserRow } from "../repositories/users.repo.js";
import { createSession } from "./session.js";
import type { SessionRow } from "../repositories/sessions.repo.js";

const INVITE_EXPIRY_DAYS = 7;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface CreatedInvite {
  id: string;
  email: string;
  invited_by: string;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
  /** Plaintext token — embedded in the shareable accept link, never re-derivable once issued. */
  token: string;
}

/** Admin-only (system-design.md §6/§7) — returns a shareable accept link, no SMTP dependency in v0. */
export async function createInvite(
  db: AppDb,
  invitedBy: string,
  email: string,
): Promise<CreatedInvite> {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const row: invitesRepo.InviteRow = {
    id: randomUUID(),
    email,
    token_hash: hashToken(token),
    invited_by: invitedBy,
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + INVITE_EXPIRY_DAYS * 86_400_000).toISOString(),
    accepted_at: null,
  };
  await invitesRepo.insertInvite(db, row);
  return { ...row, token };
}

export class InviteInvalidError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "InviteInvalidError";
  }
}

/**
 * Public — validates an unexpired/unaccepted invite, creates a non-admin
 * User + per-user DEK (system-design.md §8) + session, in one step.
 */
export async function acceptInvite(
  db: AppDb,
  keyProvider: KeyProvider,
  token: string,
  input: { name: string; password: string },
): Promise<{ user: UserRow; session: SessionRow }> {
  const tokenHash = hashToken(token);
  const invite = await invitesRepo.getInviteByTokenHash(db, tokenHash);
  if (!invite) throw new InviteInvalidError("Invite not found.");
  if (invite.accepted_at !== null) throw new InviteInvalidError("Invite already accepted.");
  if (new Date(invite.expires_at).getTime() < Date.now()) {
    throw new InviteInvalidError("Invite has expired.");
  }

  const now = new Date().toISOString();
  const dek = await createWrappedDek(keyProvider);
  const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });

  const user: UserRow = {
    id: randomUUID(),
    name: input.name,
    email: invite.email,
    password_hash: passwordHash,
    is_admin: false,
    is_active: true,
    dek_ciphertext: dek.dekCiphertext,
    dek_wrap_version: dek.dekWrapVersion,
    created_at: now,
  };
  await insertUser(db, user);
  await invitesRepo.markInviteAccepted(db, invite.id, now);

  const session = await createSession(db, user.id, {});
  return { user, session };
}
