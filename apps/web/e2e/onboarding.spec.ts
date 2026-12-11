import { expect, test, type Page } from "@playwright/test";
import { GOOD_CODE, mockApi, open } from "./mock-api";

const NEW_AGENT = { name: "Ada's Agent", onboardedAt: null };
const focusedLabel = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim());

/** Frames on the workspace, before its arrival fade starts, where it shows through. */
async function sampleFrames(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: unknown[] };
    w.__frames = [];
    const tick = () => {
      const app = document.querySelector(".app-root");
      const dark = document.querySelector(".warp-dark");
      w.__frames.push({
        path: location.pathname,
        app: app ? Number(getComputedStyle(app).opacity) : 0,
        arrive: app?.getAttribute("data-arrive") ?? "-",
        dark: dark ? Number(getComputedStyle(dark).opacity) : 0,
        streaks: [...document.querySelectorAll(".streaks")].filter((e) => getComputedStyle(e).display !== "none").length,
      });
      if (w.__frames.length < 300) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
type Frame = { path: string; app: number; arrive: string; dark: number; streaks: number };
const frames = (page: Page) => page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);
const unfaded = (f: Frame[]) => {
  const arriving = f.findIndex((x) => x.arrive === "true");
  return f.slice(0, arriving < 0 ? f.length : arriving).filter((x) => x.path === "/" && x.app > 0.01 && x.dark < 0.99);
};

test("a new agent goes through all three steps and launches into the workspace", async ({ page }) => {
  const api = await mockApi(page, { signedIn: true, agent: NEW_AGENT });
  await open(page, "/welcome");

  // Step 1 · name and avatar
  await expect(page.getByRole("heading", { name: "Name your agent" })).toBeVisible();
  await expect(page.getByLabel("Name")).toHaveValue("Atlas");
  await expect(page.getByText("Step 1 of 3")).toBeAttached();
  await expect(page.getByRole("button", { name: "Back" })).toBeHidden();

  await page.getByLabel("Name").fill("");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Enter a name for your agent.")).toBeVisible();
  await expect(page.getByLabel("Name")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByLabel("Name")).toBeFocused();
  await page.getByLabel("Name").fill("Nova");

  await page.getByRole("radio", { name: "Silver" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Ember" })).toHaveAttribute("aria-checked", "true");
  expect(await focusedLabel(page)).toBe("Ember");
  await page.keyboard.press("End");
  expect(await focusedLabel(page)).toBe("Rose");
  await page.keyboard.press("ArrowRight");
  expect(await focusedLabel(page)).toBe("Silver");
  await page.keyboard.press("ArrowLeft");
  expect(await focusedLabel(page)).toBe("Rose");
  await page.keyboard.press("Home");
  expect(await focusedLabel(page)).toBe("Silver");
  await expect(page.locator('[aria-labelledby="ob-avatar-label"] [role="radio"][tabindex="0"]')).toHaveCount(1);
  await page.getByRole("radio", { name: "Violet" }).click();
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 2 · connect (Composio mocked: it returns straight to /welcome)
  await expect(page.getByRole("heading", { name: "Connect your apps" })).toBeVisible();
  await expect(page.getByText("Nova works inside the apps you connect")).toBeVisible();
  await page.getByRole("button", { name: "Connect Gmail" }).click();
  await page.waitForURL("/welcome");
  await page.locator("html[data-hydrated]").waitFor({ state: "attached" });
  await expect(page.getByRole("heading", { name: "Connect your apps" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Gmail connected" })).toHaveAttribute("aria-disabled", "true");
  await expect(page.locator("p[role=status].sr-only", { hasText: "Gmail connected" })).toBeAttached();
  await expect(page.locator('.ob-slot[data-on="true"]')).toHaveCount(1);
  expect(api.calls.find((c) => c.path.endsWith("/composio/connect"))?.body).toEqual({
    toolkit: "gmail",
    callbackUrl: expect.stringMatching(/\/welcome$/),
  });

  // Back keeps the choices, across the redirect too
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByLabel("Name")).toHaveValue("Nova");
  await expect(page.getByRole("radio", { name: "Violet" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 3 · autonomy
  await expect(page.getByRole("heading", { name: "How much can Nova do alone?" })).toBeVisible();
  const big = page.getByRole("radio", { name: /Ask for the big things/ });
  await expect(big).toHaveAttribute("aria-checked", "true");
  await big.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("radio", { name: /Act on its own/ })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Home");
  await expect(page.getByRole("radio", { name: /Ask me first/ })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowUp");
  await expect(big).toHaveAttribute("aria-checked", "true");

  // Launch: saves, then the jump; the workspace never shows before its fade
  await sampleFrames(page);
  await page.getByRole("button", { name: "Launch Nova" }).click();
  await expect(page).toHaveURL("/", { timeout: 6000 });
  await page.waitForTimeout(1500);
  const f = await frames(page);
  expect(f.some((x) => x.streaks > 0)).toBe(true);
  expect(f.some((x) => x.dark > 0.99)).toBe(true);
  expect(unfaded(f)).toHaveLength(0);
  expect(api.calls.find((c) => c.method === "PATCH")?.body).toEqual({ name: "Nova", avatar: "violet", approvalPolicy: "external_actions", onboarded: true });
  await expect(page.locator('[data-avatar="violet"]')).toBeVisible();
  // Saved progress is gone after launch.
  expect(await page.evaluate(() => sessionStorage.getItem("oryxa:onboarding"))).toBeNull();
});

test("reduced motion: no streaks or camera moves, still cuts to black", async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await mockApi(page, { signedIn: true, agent: NEW_AGENT });
  await open(page, "/welcome");
  await expect(page.getByRole("heading", { name: "Name your agent" })).toBeVisible();
  const cam = await page.locator(".ob-cam").evaluate((el) => getComputedStyle(el).transitionDuration);
  expect(cam.split(",").every((d) => parseFloat(d) === 0)).toBe(true);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await sampleFrames(page);
  await page.getByRole("button", { name: "Launch Atlas" }).click();
  await expect(page).toHaveURL("/", { timeout: 6000 });
  await page.waitForTimeout(1000);
  const f = await frames(page);
  expect(f.some((x) => x.streaks > 0)).toBe(false);
  expect(f.some((x) => x.dark > 0.99)).toBe(true);
  expect(unfaded(f)).toHaveLength(0);
  await context.close();
});

test("an onboarded agent skips /welcome without showing it", async ({ page }) => {
  await mockApi(page, { signedIn: true });
  await page.goto("/welcome");
  await expect(page).toHaveURL("/", { timeout: 6000 });
  await expect(page.getByRole("heading", { name: "Name your agent" })).toHaveCount(0);
});

test("the workspace holds blank and sends a new agent to /welcome", async ({ page }) => {
  await mockApi(page, { signedIn: true, agent: NEW_AGENT });
  await page.goto("/");
  await expect(page).toHaveURL("/welcome", { timeout: 6000 });
  await expect(page.getByRole("heading", { name: "Name your agent" })).toBeVisible();
});

test("signed out goes to sign-in", async ({ page }) => {
  await mockApi(page);
  await page.goto("/welcome");
  await expect(page).toHaveURL("/sign-in", { timeout: 6000 });
});

test("no agent in the active workspace offers a way out", async ({ page }) => {
  const api = await mockApi(page, { signedIn: true, agentStatus: 403 });
  await open(page, "/welcome");
  await expect(page.getByRole("heading", { name: "We couldn’t load your agent" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/sign-in", { timeout: 6000 });
  expect(api.signedIn()).toBe(false);
});

test("an existing name is kept, not replaced by the suggestion", async ({ page }) => {
  await mockApi(page, { signedIn: true, agent: { name: "Jarvis", onboardedAt: null } });
  await open(page, "/welcome");
  await expect(page.getByLabel("Name")).toHaveValue("Jarvis");
});

test("a new account from sign-up verification lands on /welcome", async ({ page }) => {
  await mockApi(page, { agent: NEW_AGENT });
  await open(page, "/sign-up");
  await page.getByLabel("Full name").fill("Ada Lovelace");
  await page.getByLabel("Work email").fill("ada@example.com");
  await page.getByLabel("Password", { exact: true }).fill("Correct-Horse-42!");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("textbox", { name: /-digit code/ }).focus();
  await page.keyboard.type(GOOD_CODE);
  await expect(page).toHaveURL("/welcome", { timeout: 6000 });
});
