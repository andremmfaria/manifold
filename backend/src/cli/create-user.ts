import type { MikroORM } from "@mikro-orm/core";

import { createUser } from "../domain/users.js";
import type { CreateUserInput } from "../domain/users.js";

/**
 * Node port of `manifold.cli::create_user` (`create-user <username> <password> [--role]
 * [--must-change-password]`). A thin wrapper over the Phase E `domain/users.ts::createUser` --
 * the CLI module owns process/argv wiring only, never re-implements the domain rule (duplicate
 * username -> `ConflictError`, DEK generation, Argon2id hashing).
 */
export interface CreateUserCliParams {
  username: string;
  password: string;
  /** CLI-facing surface stays `--role regular|superadmin` (parity with Python's command shape) --
   *  translated to the domain layer's `isSuperadmin` boolean here (Phase I.5). */
  role: "regular" | "superadmin";
  mustChangePassword: boolean;
}

export async function runCreateUser(
  orm: MikroORM,
  params: CreateUserCliParams,
  secretKey: string,
): Promise<{ username: string; role: string }> {
  const em = orm.em.fork();
  const input: CreateUserInput = {
    username: params.username,
    password: params.password,
    isSuperadmin: params.role === "superadmin",
    mustChangePassword: params.mustChangePassword,
  };
  const user = await createUser(em, input, secretKey);
  return { username: user.username, role: user.isSuperadmin ? "superadmin" : "regular" };
}
