import { defineConfig } from "@playwright/test";

/*
 * Test 19 runs end to end against the local stack: the API from
 * `docker compose up` (E2E_API_URL, port 8000 by default) and this app's
 * production build, which Playwright starts unless one is already serving
 * on E2E_PORT. Build first: `npm run build`.
 *
 * Two projects: `e2e` is the test suite (CI runs it); `screenshots` writes
 * the design-QA images to docs/screenshots/ and runs only when asked for.
 */
const port = Number(process.env.E2E_PORT ?? 3000);
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: "e2e",
  // One worker: the tests share the seeded shows and the API's per-IP limit
  // on sign-ins, and each test picks seats that are free when it starts.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    browserName: "chromium",
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
  projects: [
    { name: "e2e", testIgnore: /screenshots\.spec\.ts/ },
    { name: "screenshots", testMatch: /screenshots\.spec\.ts/, timeout: 600_000 },
  ],
  webServer: {
    command: `npm run start -- --port ${port}`,
    url: baseURL,
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
