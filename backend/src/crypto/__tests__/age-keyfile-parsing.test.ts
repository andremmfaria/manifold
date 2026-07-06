import { describe, expect, it } from "vitest";
import { parseAgeIdentity } from "../providers/age-keyfile.js";

describe("parseAgeIdentity (age-keygen output format)", () => {
  it("parses the identity line from a standard age-keygen-style keyfile", () => {
    const contents = [
      "# created: 2026-07-06T00:00:00.000Z",
      "# public key: age1exampleexampleexampleexampleexampleexampleexamplex",
      "AGE-SECRET-KEY-1EXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMP",
      "",
    ].join("\n");
    expect(parseAgeIdentity(contents)).toBe(
      "AGE-SECRET-KEY-1EXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMP",
    );
  });

  it("throws if the file has no identity line", () => {
    expect(() => parseAgeIdentity("# created: now\n# public key: age1...\n")).toThrow(/identity/);
  });
});
