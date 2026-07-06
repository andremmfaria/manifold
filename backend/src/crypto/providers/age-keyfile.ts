import { readFile } from "node:fs/promises";
import * as age from "age-encryption";
import type { KeyProvider, WrappedDek } from "../key-provider.js";

/**
 * `age-keyfile` backend for v0/v1 (system-design.md §8) — the only
 * KeyProvider implementation until `vault-transit` lands in v2. The KEK
 * is an age identity read from a keyfile (the standard `age-keygen`
 * output format: optional `#`-prefixed comment lines, then a single
 * `AGE-SECRET-KEY-1...` line), supplied to the container as a Docker
 * secret — never as an environment variable, never in application config.
 *
 * Spike outcome (Assumption 5): the `age-encryption` npm package's
 * Encrypter/Decrypter + generateIdentity/identityToRecipient API covers
 * everything this provider needs (wrap = encrypt-to-recipient, unwrap =
 * decrypt-with-identity) without shelling out to the `age`/`age-keygen`
 * CLI — the CLI-shim fallback was not needed.
 */

// age-keyfile owns the 1000-1999 wrap_version range (system-design.md §8).
const WRAP_VERSION = 1000;
const WRAP_VERSION_MIN = 1000;
const WRAP_VERSION_MAX = 1999;

export function parseAgeIdentity(keyfileContents: string): string {
  const identityLine = keyfileContents
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("#"));

  if (!identityLine) {
    throw new Error(
      "age keyfile contains no identity line (expected a non-comment line starting with AGE-SECRET-KEY-1)",
    );
  }
  return identityLine;
}

export class AgeKeyfileProvider implements KeyProvider {
  private constructor(private readonly identity: string) {}

  static async fromFile(keyfilePath: string): Promise<AgeKeyfileProvider> {
    const contents = await readFile(keyfilePath, "utf8");
    return new AgeKeyfileProvider(parseAgeIdentity(contents));
  }

  /** For tests — avoids touching the filesystem. */
  static fromIdentity(identity: string): AgeKeyfileProvider {
    return new AgeKeyfileProvider(identity);
  }

  async wrapDEK(dek: Buffer): Promise<WrappedDek> {
    const recipient = await age.identityToRecipient(this.identity);
    const encrypter = new age.Encrypter();
    encrypter.addRecipient(recipient);
    const ciphertext = await encrypter.encrypt(new Uint8Array(dek));
    return { ciphertext: Buffer.from(ciphertext), wrapVersion: WRAP_VERSION };
  }

  async unwrapDEK(ciphertext: Buffer, wrapVersion: number): Promise<Buffer> {
    if (wrapVersion < WRAP_VERSION_MIN || wrapVersion > WRAP_VERSION_MAX) {
      throw new Error(
        `age-keyfile cannot unwrap wrap_version ${wrapVersion} — outside its ${WRAP_VERSION_MIN}-${WRAP_VERSION_MAX} namespace`,
      );
    }
    const decrypter = new age.Decrypter();
    decrypter.addIdentity(this.identity);
    const plaintext = await decrypter.decrypt(new Uint8Array(ciphertext));
    return Buffer.from(plaintext);
  }
}
