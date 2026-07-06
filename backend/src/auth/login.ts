import * as argon2 from "argon2";
import type { AppDb } from "../db/index.js";
import { getUserByEmail, type UserRow } from "../repositories/users.repo.js";
import { createSession } from "./session.js";
import type { SessionRow } from "../repositories/sessions.repo.js";

export class InvalidCredentialsError extends Error {
  constructor() {
    super("Invalid email or password.");
    this.name = "InvalidCredentialsError";
  }
}

export async function login(
  db: AppDb,
  input: { email: string; password: string; rememberMe?: boolean; deviceLabel?: string | null },
): Promise<{ user: UserRow; session: SessionRow }> {
  const found = await getUserByEmail(db, input.email);
  if (!found || !found.is_active || !found.password_hash) {
    throw new InvalidCredentialsError();
  }

  const valid = await argon2.verify(found.password_hash, input.password);
  if (!valid) {
    throw new InvalidCredentialsError();
  }

  const session = await createSession(db, found.id, {
    rememberMe: input.rememberMe,
    deviceLabel: input.deviceLabel,
  });
  return { user: found, session };
}
