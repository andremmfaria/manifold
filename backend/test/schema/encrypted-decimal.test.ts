import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import "reflect-metadata";
import { Decimal } from "decimal.js";

import { decryptText } from "../../src/crypto/encryption.js";
import { withDekContext } from "../../src/crypto/dek-context.js";
import { EncryptedDecimalType } from "../../src/crypto/encrypted-types.js";

/**
 * Regression coverage for the decimal trailing-zero parity bug: `EncryptedDecimalType` used to
 * route every write through `new Decimal(value).toString()`, which normalizes away trailing
 * fractional zeros ("4.50" -> "4.5") because decimal.js does that at *parse* time -- unlike
 * Python's `Decimal`, which preserves them (`str(Decimal("4.50")) == "4.50"`). Tier-2 transaction
 * fingerprints (`src/domain/transaction-fingerprint.ts`) embed this exact string, so any
 * normalization here silently diverges Node's fingerprints from Python's for any amount with a
 * trailing fractional zero -- these tests assert the fix at the actual stored-plaintext level
 * (decrypting the produced ciphertext and comparing the raw string byte-for-byte), not just via
 * the `Decimal`-typed read accessor, since a `Decimal` instance can't even represent the
 * distinction being tested.
 */

function freshDek(): Buffer {
  return randomBytes(32);
}

test("EncryptedDecimalType: string input round-trips byte-faithfully, trailing zeros preserved (the regression case)", () => {
  const dek = freshDek();
  const type = new EncryptedDecimalType();

  withDekContext(dek, () => {
    const cases = ["4.50", "10.50", "0.00", "123.00", "-4.50", "-10.50", "42", "-7", "0"];
    for (const input of cases) {
      const stored = type.convertToDatabaseValue(input);
      assert.ok(stored, `expected a Buffer for input ${input}`);
      const plaintext = decryptText(stored as Buffer, dek);
      assert.equal(
        plaintext,
        input,
        `stored plaintext must be byte-identical to the input string (got ${plaintext} for ${input})`,
      );
    }
  });
});

test("EncryptedDecimalType: '4.50' does NOT collapse to '4.5' (the exact bug this fix addresses)", () => {
  const dek = freshDek();
  const type = new EncryptedDecimalType();

  withDekContext(dek, () => {
    const stored = type.convertToDatabaseValue("4.50");
    const plaintext = decryptText(stored as Buffer, dek);
    assert.equal(plaintext, "4.50");
    assert.notEqual(plaintext, "4.5");
  });
});

test("EncryptedDecimalType: '10.50' round-trips as '10.50' (golden fixture value)", () => {
  const dek = freshDek();
  const type = new EncryptedDecimalType();

  withDekContext(dek, () => {
    const stored = type.convertToDatabaseValue("10.50");
    const plaintext = decryptText(stored as Buffer, dek);
    assert.equal(plaintext, "10.50");

    const read = type.convertToJSValue(stored);
    assert.ok(read instanceof Decimal);
    assert.equal((read as Decimal).toString(), "10.5"); // decimal.js's inherent normalization on read -- expected, not the bug under test.
  });
});

test("EncryptedDecimalType: negative and integer strings pass through unchanged", () => {
  const dek = freshDek();
  const type = new EncryptedDecimalType();

  withDekContext(dek, () => {
    for (const input of ["-42", "-4.50", "0", "-0.00"]) {
      const stored = type.convertToDatabaseValue(input);
      assert.equal(decryptText(stored as Buffer, dek), input);
    }
  });
});

test("EncryptedDecimalType: full write/read round-trip via convertToJSValue still yields a usable Decimal", () => {
  const dek = freshDek();
  const type = new EncryptedDecimalType();

  withDekContext(dek, () => {
    const stored = type.convertToDatabaseValue("4.50");
    const read = type.convertToJSValue(stored);
    assert.ok(read instanceof Decimal, "read value must remain a Decimal instance");
    assert.ok(read!.equals(new Decimal("4.5")));
    // Arithmetic must still work -- recurrence.ts's decimalMean/decimalSampleStdev depend on
    // this (`.plus`/`.minus`/`.dividedBy`/`.pow`/`.sqrt`), so read-side deliberately stays a
    // Decimal, not a raw string, even though the string carries information the Decimal can't.
    assert.ok(read!.plus(new Decimal("0.5")).equals(new Decimal("5")));
  });
});

test("EncryptedDecimalType: malformed decimal strings are rejected, not silently coerced", () => {
  const dek = freshDek();
  const type = new EncryptedDecimalType();

  withDekContext(dek, () => {
    for (const bad of ["4.5.0", "abc", "4,50", "", " 4.50", "4.50 ", "1e10", "+4.50", "."]) {
      assert.throws(
        () => type.convertToDatabaseValue(bad),
        /not a well-formed decimal string/,
        `expected ${JSON.stringify(bad)} to be rejected`,
      );
    }
  });
});

test("EncryptedDecimalType: Decimal instance and number input still go through decimal.js (unchanged, non-parity-critical path)", () => {
  const dek = freshDek();
  const type = new EncryptedDecimalType();

  withDekContext(dek, () => {
    const fromDecimal = type.convertToDatabaseValue(new Decimal("4.50"));
    assert.equal(decryptText(fromDecimal as Buffer, dek), "4.5");

    const fromNumber = type.convertToDatabaseValue(4.5);
    assert.equal(decryptText(fromNumber as Buffer, dek), "4.5");
  });
});

test("EncryptedDecimalType: null/undefined still map to null on write, and null on read", () => {
  const dek = freshDek();
  const type = new EncryptedDecimalType();

  withDekContext(dek, () => {
    assert.equal(type.convertToDatabaseValue(null), null);
    assert.equal(type.convertToDatabaseValue(undefined), null);
    assert.equal(type.convertToJSValue(null), null);
    assert.equal(type.convertToJSValue(undefined), null);
  });
});
