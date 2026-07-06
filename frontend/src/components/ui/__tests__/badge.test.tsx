import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Badge } from "../badge.js";

describe("Badge", () => {
  it("renders its label text", () => {
    render(<Badge tone="primary">CONNECTED</Badge>);
    expect(screen.getByText("CONNECTED")).toBeTruthy();
  });

  it("never uses green/emerald classes for status color (design-brief.md §12)", () => {
    render(<Badge tone="primary">OK</Badge>);
    const el = screen.getByText("OK");
    expect(el.className).not.toMatch(/\b(green|emerald)-/);
  });
});
