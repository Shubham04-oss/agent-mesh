import { defineConfig } from "@playwright/test";

/**
 * Screenshots of every auth and onboarding screen, desktop and phone, with
 * the API mocked (e2e/mock-api.ts). Not a test suite: it writes PNGs to
 * ./screens (gitignored) for design review.
 *
 *   pnpm --filter @agent-mesh/web screens
 *
 * Scene pictures load only when VITE_SCENE_BASE_URL is set in the
 * environment (they are never committed); otherwise the starfield shows.
 */
const PORT = 5182;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "screens.spec.ts",
  workers: 2,
  retries: 0,
  reporter: "list",
  timeout: 120_000,
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "off",
    deviceScaleFactor: 1,
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
    { name: "phone", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
  ],
  webServer: {
    command: `pnpm exec vite dev --port ${PORT} --strictPort --bypass-lock`,
    url: `http://localhost:${PORT}/sign-in`,
    reuseExistingServer: true,
    timeout: 120_000,
    env: { VITE_SCENE_BASE_URL: process.env.VITE_SCENE_BASE_URL ?? "" },
  },
});
