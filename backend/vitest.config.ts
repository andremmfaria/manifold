import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Exclude the tsc build output — otherwise vitest picks up both the
    // TypeScript sources and their compiled dist/ copies as separate test files.
    exclude: ["**/node_modules/**", "**/dist/**", "**/.turbo/**"],
  },
});
