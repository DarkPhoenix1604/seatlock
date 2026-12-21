import path from "node:path";

import { defineConfig } from "vitest/config";

// Unit tests cover the pure logic (seat merging, layout, keyboard moves,
// best-available, formatting). Browser behaviour is covered by Playwright.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: { include: ["src/**/*.test.ts"], environment: "node" },
});
