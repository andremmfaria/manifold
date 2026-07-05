import assert from "node:assert/strict";
import { mkdtempSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import "reflect-metadata";
import { MikroORM } from "@mikro-orm/sqlite";

import { decryptBytes, decryptText, dekMasterKey } from "../../src/crypto/encryption.js";

// Real, harness-captured SQLite DB with actual production-shaped encrypted data (Phase B's
// verified crypto against real rows, not synthetic vectors) -- committed at
// .plans/redesign/dbharness/fixture.db. Copied to a fresh scratch dir before every open; the
// original is never written to (per task instructions).
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_SOURCE = path.resolve(__dirname, "../../../.plans/redesign/dbharness/fixture.db");
// Matches dbharness/run_harness.sh's exported SECRET_KEY, confirmed against harness.py's
// EncryptionService() calls (no override passed -- uses settings.secret_key == this value).
const SECRET_KEY = "dev-secret-key";

function openFixtureCopy() {
  const dir = mkdtempSync(path.join(tmpdir(), "manifold-fixture-"));
  const dest = path.join(dir, "fixture.db");
  copyFileSync(FIXTURE_SOURCE, dest);
  return dest;
}

test("EncryptedText round-trip: real stored blob from dbharness/fixture.db decrypts to the golden fixture's plaintext (b_encrypted_column_roundtrip)", async () => {
  const dbPath = openFixtureCopy();
  const orm = await MikroORM.init({
    dbName: dbPath,
    entities: [],
    discovery: { warnWhenNoEntities: false },
  });
  try {
    const connection = orm.em.getConnection();

    // Raw byte read, bypassing any custom Type -- equivalent to the Python harness's
    // `text("SELECT display_name, currency, iban FROM accounts WHERE id = :id")` bypass.
    const userRows = (await connection.execute(
      "select encrypted_dek from users where username = ?",
      ["alice"],
    )) as Array<{ encrypted_dek: Buffer }>;
    assert.equal(userRows.length, 1, "expected the harness's seeded 'alice' user to exist");

    const masterKey = dekMasterKey(SECRET_KEY);
    const userDek = decryptBytes(userRows[0].encrypted_dek, masterKey);
    assert.equal(userDek.length, 32, "DEK is 32 raw bytes");

    const accountRows = (await connection.execute(
      "select display_name, currency, iban from accounts where provider_account_id = ?",
      ["acct-encrypted-roundtrip-1"],
    )) as Array<{ display_name: Buffer; currency: Buffer; iban: Buffer }>;
    assert.equal(accountRows.length, 1, "expected the harness's seeded roundtrip account to exist");

    const row = accountRows[0];
    assert.equal(decryptText(row.display_name, userDek), "Joint Account");
    assert.equal(decryptText(row.currency, userDek), "GBP");
    assert.equal(decryptText(row.iban, userDek), "GB29NWBK60161331926819");

    // Layout sanity: nonce(12) || ciphertext || tag(16), same as Phase B's verified vectors.
    assert.ok(row.display_name.length >= 12 + 16);
  } finally {
    await orm.close();
  }
});
