import { describe, expect, it } from "vitest";
import * as age from "age-encryption";
import { AgeKeyfileProvider } from "../providers/age-keyfile.js";
import { createWrappedDek, unwrapDek } from "../dek.js";

describe("AgeKeyfileProvider (KeyProvider)", () => {
  it("wrap -> unwrap round-trips to the exact original DEK", async () => {
    const identity = await age.generateIdentity();
    const provider = AgeKeyfileProvider.fromIdentity(identity);

    const record = await createWrappedDek(provider);
    const dek = await unwrapDek(provider, record);

    // Re-wrapping the unwrapped key and unwrapping again must still match —
    // proves the roundtrip isn't accidentally passing due to shared state.
    const rewrapped = await provider.wrapDEK(dek);
    const dekAgain = await provider.unwrapDEK(rewrapped.ciphertext, rewrapped.wrapVersion);
    expect(dekAgain.equals(dek)).toBe(true);
  });

  it("produces ciphertext that never contains the plaintext DEK as a substring", async () => {
    const identity = await age.generateIdentity();
    const provider = AgeKeyfileProvider.fromIdentity(identity);
    const record = await createWrappedDek(provider);
    const dek = await unwrapDek(provider, record);

    expect(record.dekCiphertext).not.toContain(dek.toString("base64"));
    expect(record.dekCiphertext).not.toContain(dek.toString("hex"));
  });

  it("throws when unwrapping a wrap_version outside its 1000-1999 namespace", async () => {
    const identity = await age.generateIdentity();
    const provider = AgeKeyfileProvider.fromIdentity(identity);
    const record = await createWrappedDek(provider);

    await expect(
      provider.unwrapDEK(Buffer.from(record.dekCiphertext, "base64"), 2000),
    ).rejects.toThrow(/wrap_version/);
    await expect(
      provider.unwrapDEK(Buffer.from(record.dekCiphertext, "base64"), 999),
    ).rejects.toThrow(/wrap_version/);
  });

  it("fails to unwrap with the wrong identity (wrong KEK)", async () => {
    const identityA = await age.generateIdentity();
    const identityB = await age.generateIdentity();
    const providerA = AgeKeyfileProvider.fromIdentity(identityA);
    const providerB = AgeKeyfileProvider.fromIdentity(identityB);

    const record = await createWrappedDek(providerA);
    await expect(unwrapDek(providerB, record)).rejects.toThrow();
  });
});
