// @ts-check
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";

/**
 * Shared flat ESLint config for api/, backend/, frontend/.
 *
 * Two project-specific rules encode binding architectural constraints from
 * the v0 plan, not general style preference:
 *  - no hand-written `*Request`/`*Response` interfaces in backend/src or
 *    frontend/src (the TypeSpec-generated client is the only source of wire
 *    types).
 *  - no `dangerouslySetInnerHTML` anywhere (json_import/TrueLayer payloads
 *    are untrusted third-party content rendered into the SPA).
 */
export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/.turbo/**",
      "**/node_modules/**",
      "**/coverage/**",
      "backend/drizzle/migrations/**",
      "api/dist/**",
      "api/tsp-output/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // api/ and backend/ are Node-executed (server, scripts, drizzle config);
    // frontend/ is browser-executed. Both get their runtime globals so
    // `console`/`process`/`window`/etc. aren't flagged as undefined.
    files: ["api/**/*.{ts,tsx,mjs,cjs,js}", "backend/**/*.{ts,tsx,mjs,cjs,js}"],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["frontend/**/*.{ts,tsx,mjs,cjs,js}"],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ["*.mjs", "*.cjs"],
    languageOptions: { globals: globals.node },
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: ["backend/src/**/*.{ts,tsx}", "frontend/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          // Excludes interfaces nested inside a `declare module "..."` block
          // (e.g. Fastify's own FastifyRequest/FastifyInstance augmentation)
          // — those are extending a third-party library's own type, not
          // declaring a hand-rolled wire-type DTO.
          selector:
            "TSInterfaceDeclaration[id.name=/^.*(Request|Response)$/]:not(TSModuleDeclaration TSInterfaceDeclaration)",
          message:
            "Hand-written *Request/*Response interfaces are forbidden — import wire types from the generated @manifold/api client instead.",
        },
      ],
    },
  },
  {
    files: ["frontend/src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      // Only the two long-established hooks rules — eslint-plugin-react-hooks
      // v6's "recommended" preset bundles the full React Compiler-readiness
      // rule set (purity/set-state-in-effect/incompatible-library/etc.),
      // which is tuned for projects adopting the compiler. This project
      // doesn't (no babel-plugin-react-compiler), so those rules would just
      // flag idiomatic, correct code (e.g. TanStack Table/Router's own hooks).
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "no-restricted-properties": [
        "error",
        {
          object: "*",
          property: "dangerouslySetInnerHTML",
          message:
            "dangerouslySetInnerHTML is forbidden — untrusted provider/import content must render through React's default escaping.",
        },
      ],
    },
  },
  {
    // Milestone 2, task 7: route handlers must never read/write the
    // *_ciphertext columns directly — every encrypt/decrypt happens inside
    // backend/src/repositories/**, which is the only code allowed to import
    // the raw dialect schema modules.
    files: ["backend/src/routes/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/drizzle/schema.*", "**/drizzle/spec/*"],
              message:
                "Routes must not import the raw Drizzle schema directly — go through backend/src/repositories/** instead.",
            },
          ],
        },
      ],
    },
  },
);
