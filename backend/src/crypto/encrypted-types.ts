import { BlobType, Type } from "@mikro-orm/core";
import type { EntityProperty, Platform } from "@mikro-orm/core";
import { Decimal } from "decimal.js";

import { decryptText, encryptText } from "./encryption.js";
import { requireDek } from "./dek-context.js";

/**
 * MikroORM `Type` ports of `manifold.security.types.EncryptedText/EncryptedJSON/EncryptedDecimal`
 * (SQLAlchemy `TypeDecorator(LargeBinary)`). All three: (a) fetch the active DEK via
 * `requireDek()` — throws `NoEncryptionContextError` if unset, matching Python's
 * `RuntimeError("No encryption context set")`; (b) encrypt/decrypt with AES-256-GCM via
 * `encryption.ts` (Phase B-verified primitives); (c) report the platform's native blob column
 * type (`BYTEA`/`BLOB`) via the same mechanism `BlobType` uses, so the underlying DDL is
 * identical to the Python `LargeBinary` column across all 3 dialects.
 *
 * Serialization formats (verified against `security/types.py` + `encryption.py`, must decrypt
 * existing production data):
 *   - Text    = utf-8
 *   - JSON    = `JSON.parse`/`JSON.stringify` (reads Python's `json.dumps` output fine; NOT
 *               byte-equality tested against Python ciphertext — Node re-encrypts with a fresh
 *               nonce and `JSON.stringify` spacing, so ciphertext bytes legitimately differ).
 *   - Decimal = decimal string. String input (the parity-safe path -- required for anything that
 *               feeds a Tier-2 fingerprint) is validated and stored UNCHANGED, never through
 *               `decimal.js` or `Number` (decimal.js normalizes away trailing zeros at parse
 *               time, e.g. `new Decimal("4.50").toString() === "4.5"`, which Python's
 *               `str(Decimal("4.50")) == "4.50"` does not do). A `Decimal` instance or `number`
 *               is still accepted for non-parity-sensitive callers (e.g. computed statistics),
 *               going through decimal.js as before.
 */

abstract class EncryptedBlobType<JSType> extends Type<JSType | null, Buffer | null> {
  override getColumnType(prop: EntityProperty, platform: Platform): string {
    return platform.getBlobDeclarationSQL();
  }

  override compareAsType(): string {
    return "Buffer";
  }

  /**
   * Load-bearing override, NOT a performance nicety -- without it, MikroORM's dirty-checking
   * (`EntityComparator`, which compares `Buffer`-typed properties byte-for-byte by default) will
   * treat EVERY encrypted property as "changed" on every flush that revisits an already-managed
   * entity: AES-GCM output is nondeterministic (fresh random nonce every call, per
   * `encryption.ts`), so re-encrypting the *same* plaintext always produces different ciphertext
   * bytes. Empirically confirmed while building the F6 identity-map-leak test
   * (`test/schema/dek-context.test.ts`): with the default byte comparison, a second, unrelated
   * `flush()` under a *different* DEK context (e.g. the next owner in a per-owner loop) that
   * still has the first owner's entity sitting in the same EntityManager's identity map treats
   * that entity as dirty purely from nonce drift and re-persists it -- re-encrypting under the
   * *second* owner's DEK and silently corrupting the first owner's row. Decrypting both sides
   * (using the currently-active DEK -- both values were necessarily produced under a single DEK
   * context, since encrypted columns can't be compared across owners at all) and comparing
   * plaintext bytes is both correct and immune to nonce randomness.
   */
  override compareValues(a: Buffer | null, b: Buffer | null): boolean {
    if (a === b) return true;
    if (a === null || b === null) return false;
    const dek = requireDek();
    return decryptText(a, dek) === decryptText(b, dek);
  }
}

export class EncryptedTextType extends EncryptedBlobType<string> {
  override convertToDatabaseValue(value: string | null | undefined): Buffer | null {
    if (value === null || value === undefined) {
      return null;
    }
    return encryptText(value, requireDek());
  }

  override convertToJSValue(value: Buffer | null | undefined): string | null {
    if (value === null || value === undefined) {
      return null;
    }
    return decryptText(toBuffer(value), requireDek());
  }
}

export class EncryptedJSONType extends EncryptedBlobType<unknown> {
  override convertToDatabaseValue(value: unknown): Buffer | null {
    if (value === null || value === undefined) {
      return null;
    }
    const dek = requireDek();
    return encryptText(JSON.stringify(value), dek);
  }

  override convertToJSValue(value: Buffer | null | undefined): unknown {
    if (value === null || value === undefined) {
      return null;
    }
    const dek = requireDek();
    return JSON.parse(decryptText(toBuffer(value), dek));
  }
}

/**
 * Well-formed plain-decimal literal: optional leading `-`, at least one integer digit, optional
 * `.` + fractional digits. Deliberately narrow (no `+`, no exponent notation, no leading `.`) --
 * this codebase's decimal strings are always provider/DB-sourced amounts formatted this way
 * (`sync-engine.ts`'s `item.amount: string`, `transaction-fingerprint.ts`'s `amount` param), never
 * user-typed free-form numerals. Python's `Decimal` constructor is more permissive, but nothing in
 * this codebase relies on that broader grammar for values that flow through this column type.
 */
const DECIMAL_STRING_PATTERN = /^-?\d+(\.\d+)?$/;

export class EncryptedDecimalType extends EncryptedBlobType<Decimal> {
  override convertToDatabaseValue(
    value: Decimal | string | number | null | undefined,
  ): Buffer | null {
    if (value === null || value === undefined) {
      return null;
    }
    const dek = requireDek();
    let asString: string;
    if (typeof value === "string") {
      // Parity-safe path (PREFERRED): Python's `EncryptedDecimal.process_bind_param` stores
      // `str(Decimal(...))`, and Python's `Decimal` preserves trailing zeros/significant digits
      // exactly as constructed -- `str(Decimal("4.50")) == "4.50"`. decimal.js does NOT: it
      // normalizes away trailing zeros at *parse* time (`new Decimal("4.50").toString() ===
      // "4.5"`, confirmed empirically), before any `toString()` call ever runs -- the digit is
      // unrecoverable once wrapped in a `Decimal` instance. Tier-2 transaction fingerprints
      // (`transaction-fingerprint.ts`'s `computeContentHash`) embed this exact string in their
      // preimage, so normalizing here would diverge Node's fingerprints from Python's for any
      // amount with trailing fractional zeros. The only byte-faithful option for string input is
      // to validate it's a well-formed decimal literal and pass it through COMPLETELY UNCHANGED
      // -- never round-tripping through `decimal.js` or `Number`. Callers that need byte-exact
      // parity (anything writing amounts that later feed a fingerprint or must match a Python-
      // written row) MUST pass a string, not a `Decimal`/`number`.
      if (!DECIMAL_STRING_PATTERN.test(value)) {
        throw new Error(
          `EncryptedDecimalType: not a well-formed decimal string, refusing to store: ${JSON.stringify(value)}`,
        );
      }
      asString = value;
    } else {
      // Only reached for an actual `Decimal` instance or a `number` -- e.g. `recurrence.ts`'s
      // computed `amountMean`/`amountStddev` statistics, which have no meaningful "trailing
      // zero" provenance to preserve (they're derived values, not stored raw amounts). This path
      // still loses trailing-zero fidelity exactly like before this fix; it is NOT the parity-
      // safe path and must not be used for values that feed a fingerprint.
      asString = value instanceof Decimal ? value.toString() : new Decimal(value).toString();
    }
    return encryptText(asString, dek);
  }

  override convertToJSValue(value: Buffer | null | undefined): Decimal | null {
    if (value === null || value === undefined) {
      return null;
    }
    const dek = requireDek();
    // Deliberately still returns a `Decimal` instance, NOT the raw decrypted string, even though
    // that string may carry trailing zeros the `Decimal` can't preserve through `toString()`.
    // `recurrence.ts`'s `decimalMean`/`decimalSampleStdev` call real `Decimal` arithmetic
    // (`.plus`/`.minus`/`.dividedBy`/`.pow`/`.sqrt`) on values read back through this exact path
    // -- returning a string here would compile (properties are typed `unknown`) but throw at
    // runtime (`value.plus is not a function`) the first time recurrence detection runs. The one
    // consumer that needs the byte-exact string for parity (`computeContentHash`, via
    // `sync-engine.ts`) already sources it from the un-decrypted provider DTO string
    // (`item.amount: string`), never from a `Decimal` read back through this getter -- so no
    // fingerprint-parity benefit would be gained by changing this, only a correctness regression.
    return new Decimal(decryptText(toBuffer(value), dek));
  }
}

/**
 * Task 8 (`email_suppression.address_hmac`): raw (unencrypted) HMAC-SHA256 output, 32 bytes.
 * MariaDB does not allow a UNIQUE index on an unbounded BLOB without an explicit prefix length
 * (`schema-truth.md` quirk 9, empirically confirmed in this phase's alembic-head re-run: MariaDB
 * accepts the Python migration's unbounded BLOB with a truncating warning, silently limiting the
 * index to a key-length prefix). This type declares `VARBINARY(32)` on MariaDB specifically
 * (lossless -- HMAC-SHA256 raw output is always exactly 32 bytes) while staying the platform's
 * native blob type (`BYTEA`/`BLOB`) on PostgreSQL/SQLite, matching the Python model everywhere
 * except this one deliberate, whitelisted MariaDB divergence (schema-diff.ts, docs/schema-baseline.md).
 */
export class HmacBinaryType extends BlobType {
  override getColumnType(prop: EntityProperty, platform: Platform): string {
    if (platform.constructor.name === "MariaDbPlatform") {
      return "varbinary(32)";
    }
    return super.getColumnType(prop, platform);
  }
}

function toBuffer(value: Buffer | Uint8Array): Buffer {
  return Buffer.isBuffer(value) ? value : Buffer.from(value);
}
