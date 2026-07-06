import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptField, encryptField } from "../field-encryption.js";

describe("field-encryption (AES-256-GCM)", () => {
  it("round-trips plaintext exactly", () => {
    const dek = randomBytes(32);
    const plaintext = "Tesco Stores 3847 — café ☕ 日本語";
    const packed = encryptField(dek, plaintext);
    expect(decryptField(dek, packed)).toBe(plaintext);
  });

  it("produces different ciphertext for the same plaintext on each call (random IV)", () => {
    const dek = randomBytes(32);
    const a = encryptField(dek, "same input");
    const b = encryptField(dek, "same input");
    expect(a).not.toBe(b);
    expect(decryptField(dek, a)).toBe("same input");
    expect(decryptField(dek, b)).toBe("same input");
  });

  it("never contains the plaintext as a substring in the packed ciphertext", () => {
    const dek = randomBytes(32);
    const plaintext = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const packed = encryptField(dek, plaintext);
    expect(packed).not.toContain(plaintext);
  });

  it("fails to decrypt with the wrong key", () => {
    const dek1 = randomBytes(32);
    const dek2 = randomBytes(32);
    const packed = encryptField(dek1, "secret");
    expect(() => decryptField(dek2, packed)).toThrow();
  });

  it("fails to decrypt if the packed ciphertext is tampered with", () => {
    const dek = randomBytes(32);
    const packed = encryptField(dek, "secret");
    const buf = Buffer.from(packed, "base64");
    const lastIndex = buf.length - 1;
    buf.writeUInt8(buf.readUInt8(lastIndex) ^ 0xff, lastIndex); // flip a byte in the ciphertext
    const tampered = buf.toString("base64");
    expect(() => decryptField(dek, tampered)).toThrow();
  });
});
