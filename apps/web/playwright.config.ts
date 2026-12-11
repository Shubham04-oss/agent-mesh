import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests for the auth and onboarding flows. They run against the vite
 * dev server with every /api call mocked in the page (e2e/mock-api.ts), so
 * they need no cloud worker, database or email.
 *
 *   pnpm --filter @agent-mesh/web test:e2e
 */
const PORT = 5181;

export default defineConfig({
  testDir: "./e2e",
  // Screenshots have their own config and script (playwright.screens.config.ts).
  testIgnore: "screens.spec.ts",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  timeout: 30_000,
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "off",
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: `pnpm exec vite dev --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/sign-in`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    // Scene pictures stay off: the starfield fallback is enough for tests.
    env: { VITE_SCENE_BASE_URL: "" },
  },
});
