import { mkdirSync } from "node:fs";
import { test, type Page } from "@playwright/test";
import { EMAIL_CODE_LENGTH } from "@agent-mesh/shared/auth";
import { GOOD_CODE, GOOD_TOKEN, PASSWORD, mockApi, open, typeCode } from "./mock-api";

/**
 * Design-review screenshots (not assertions): run with
 * `pnpm --filter @agent-mesh/web screens`. Files land in apps/web/screens/
 * as `<desktop|phone>-NN-<name>.png`. Each screen waits for its entrance
 * animations to settle; nothing is staged or polished for the camera.
 */
const OUT = "screens";
const SETTLE = 1800;
const ADA = "ada@example.com";
mkdirSync(OUT, { recursive: true });

async function shot(page: Page, name: string, settle = SETTLE) {
  await page.waitForTimeout(settle);
  const device = test.info().project.name;
  await page.screenshot({ path: `${OUT}/${device}-${name}.png` });
}

// The flows are independent, so they run in parallel; files sort by number.
test("01–03 sign in", async ({ page }) => {
  await mockApi(page, { accounts: [ADA] });
  await open(page, "/sign-in");
  await shot(page, "01-signin-empty");
  await page.getByLabel("Email").fill(ADA);
  await shot(page, "02-signin-email-typed", 300);
  await page.getByLabel("Password", { exact: true }).fill("wrong-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByText("Email or password is incorrect.").waitFor();
  await shot(page, "03-signin-incorrect", 900);
});

test("04–05 sign in by code", async ({ page }) => {
  await mockApi(page);
  // Hold the check open so the filled code stays on screen.
  await page.route("**/api/auth/code/verify", () => new Promise(() => {}));
  await open(page, "/sign-in/code");
  await page.getByLabel("Email").fill(ADA);
  await page.getByRole("button", { name: "Send code" }).click();
  await page.getByRole("heading", { name: "Check your email" }).waitFor();
  await shot(page, "04-code-step-empty");
  await typeCode(page, GOOD_CODE);
  await shot(page, `05-code-step-${EMAIL_CODE_LENGTH}-digits-filled`, 600);
});

test("06–08 sign up", async ({ page }) => {
  await mockApi(page);
  await open(page, "/sign-up");
  await shot(page, "06-signup-empty");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByText("Enter your name.").waitFor();
  await shot(page, "08-signup-field-errors", 900);
  await page.getByLabel("Full name").fill("Ada Lovelace");
  await page.getByLabel("Work email").fill(ADA);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: "Check your email" }).waitFor();
  await shot(page, "07-signup-check-your-email");
});

test("09–11 password recovery", async ({ page }) => {
  await mockApi(page);
  await open(page, "/forgot-password");
  await shot(page, "09-forgot-password");
  await open(page, `/reset-password?token=${GOOD_TOKEN}`);
  await shot(page, "10-reset-password-valid-token");
  await open(page, "/reset-password?token=expired");
  await page.getByLabel("New password").fill("A-much-better-password-9");
  await page.getByRole("button", { name: "Save and sign in" }).click();
  await page.getByRole("heading", { name: "This link has expired" }).waitFor();
  await shot(page, "11-reset-password-expired", 900);
});

test("12 Google error toast", async ({ page }) => {
  await mockApi(page);
  await open(page, "/sign-in?error=google_failed");
  await page.getByText("Google sign-in didn’t finish.").waitFor();
  await shot(page, "12-google-failed-toast");
});

test("13 resend countdown after a 429", async ({ page }) => {
  await mockApi(page);
  await open(page, "/sign-up");
  await page.getByLabel("Full name").fill("Ada Lovelace");
  await page.getByLabel("Work email").fill("new@example.com");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: "Check your email" }).waitFor();
  await page.clock.install();
  await page.clock.fastForward(31_000);
  await page.route("**/api/auth/verify/resend", (route) =>
    route.fulfill({ status: 429, headers: { "retry-after": "45" }, contentType: "application/json", body: JSON.stringify({ error: { code: "rate_limited", message: "Slow down" } }) }),
  );
  await page.getByRole("button", { name: "Resend code" }).click();
  await page.getByText("Too many tries.").waitFor();
  await page.clock.runFor(600);
  await shot(page, "13-resend-429-countdown", 300);
});

test("14–17 onboarding and the first workspace", async ({ page }) => {
  await mockApi(page, { signedIn: true, agent: { name: "Ada's Agent", onboardedAt: null } });
  await open(page, "/welcome");
  await page.getByRole("heading", { name: "Name your agent" }).waitFor();
  await shot(page, "14-onboarding-name-avatar", 2400);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("heading", { name: "Connect your apps" }).waitFor();
  await shot(page, "15-onboarding-connect-apps", 2400);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("heading", { name: /How much can .* do alone\?/ }).waitFor();
  await shot(page, "16-onboarding-autonomy", 2400);
  await page.getByRole("button", { name: /^Launch / }).click();
  await page.waitForURL((url) => url.pathname === "/", { timeout: 10_000 });
  await shot(page, "17-workspace-first-run", 2500);
});

