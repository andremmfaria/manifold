import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

// Dev-*and*-preview proxy to the backend, under the `/api` prefix — this
// must NOT overlap with the SPA's own client-side page routes (`/accounts`,
// `/transactions`, `/connections` are both API resource paths *and* SPA
// page routes!). Proxying bare resource-name prefixes caused a direct
// navigation/reload of e.g. `/transactions` to be intercepted by the proxy
// and forwarded to the backend instead of serving the SPA's index.html
// (caught by the Milestone 5 E2E test's theme-persists-across-reload
// assertion). `/api/*` is stripped before forwarding, since the backend
// itself mounts routes bare (the TypeSpec contract's `@server("/api", ...)`
// is documentation metadata for the OpenAPI `servers` field, not a
// physical path prefix the Fastify app applies).
const apiProxy = {
  "/api": {
    target: "http://localhost:3000",
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api/, ""),
  },
};

export default defineConfig({
  plugins: [
    tanstackRouter({ target: "react", autoCodeSplitting: true, routesDirectory: "src/routes" }),
    react(),
    tailwindcss(),
  ],
  server: {
    port: 5173,
    proxy: apiProxy,
  },
  preview: {
    port: 4173,
    proxy: apiProxy,
  },
  build: {
    outDir: "dist",
  },
});
