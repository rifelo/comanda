import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// Evals call the real Claude API (they cost money): never part of `vitest run`.
// pnpm eval:whatsapp           → runs every case
// pnpm eval:whatsapp:menu      → refreshes the frozen menu + local data from prod
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
      // Outside Next, server modules import fine.
      "server-only": fileURLToPath(new URL("./evals/whatsapp/server-only-vacio.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["evals/**/*.eval.ts"],
    globals: false,
    testTimeout: 60 * 60 * 1000,
    hookTimeout: 60_000,
  },
});
