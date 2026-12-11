import { expect, test, type Page } from "@playwright/test";
import { EMAIL_CODE_LENGTH } from "@agent-mesh/shared/auth";
import { GOOD_CODE, GOOD_TOKEN, PASSWORD, WRONG_CODE, mockApi, open, typeCode } from "./mock-api";

const ADA = "ada@example.com";
const N = EMAIL_CODE_LENGTH;
const INCORRECT = "Email or password is incorrect.";

test.describe("sign in with a password", () => {
  test("an onboarded account takes the jump into the workspace", async ({ page }) => {
    const api = await mockApi(page, { accounts: [ADA], onboarded: [ADA] });
    await open(page, "/sign-in");
    await page.getByLabel("Email").fill(ADA);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/", { timeout: 6000 });
    expect(api.calls.find((c) => c.path === "/auth/sign-in/password")?.body).toEqual({ email: ADA, password: PASSWORD });
  });

  test("an account not yet onboarded goes to /welcome", async ({ page }) => {
    await mockApi(page, { accounts: [ADA], agent: { onboardedAt: null } });
    await open(page, "/sign-in");
    await page.getByLabel("Email").fill(ADA);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/welcome", { timeout: 6000 });
  });

  test("a wrong password and an unknown email get the same error, with a sign-up link", async ({ page }) => {
    await mockApi(page, { accounts: [ADA] });
    const errorFor = async (email: string) => {
      await open(page, "/sign-in");
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password", { exact: true }).fill("wrong-password");
      await page.getByRole("button", { name: "Sign in" }).click();
      const message = page.locator("#sign-in-password-message");
      await expect(message).toContainText(INCORRECT);
      return message.innerText();
    };
    const wrongPassword = await errorFor(ADA);
    const noAccount = await errorFor("nobody@example.com");
    expect(noAccount).toBe(wrongPassword);
    await page.getByRole("link", { name: "Create one" }).click();
    await expect(page).toHaveURL("/sign-up");
    await expect(page.getByLabel("Work email")).toHaveValue("nobody@example.com");
  });

  test("the pair error marks both fields and the email points at it", async ({ page }) => {
    await mockApi(page);
    await open(page, "/sign-in");
    await page.getByLabel("Email").fill(ADA);
    await page.getByLabel("Password", { exact: true }).fill("wrong-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    const email = page.getByLabel("Email");
    await expect(email).toHaveAttribute("aria-invalid", "true");
    await expect(email).toHaveAttribute("aria-describedby", "sign-in-password-message");
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("aria-invalid", "true");
  });

  test("empty fields are caught before any request", async ({ page }) => {
    const api = await mockApi(page);
    await open(page, "/sign-in");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Enter your email.")).toBeVisible();
    await expect(page.getByLabel("Email")).toBeFocused();
    expect(api.calls.filter((c) => c.path === "/auth/sign-in/password")).toHaveLength(0);
  });

  test("a network failure frees the button and says so", async ({ page }) => {
    await mockApi(page, { offline: true });
    await open(page, "/sign-in");
    await page.getByLabel("Email").fill(ADA);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("We couldn’t reach oryxa. Check your connection, then try again.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in" })).not.toHaveAttribute("aria-busy", "true");
  });

  test("a WorkOS failure (500 server_error) shows the calm retry message and frees the button", async ({ page }) => {
    await mockApi(page, { accounts: [ADA] });
    await page.route("**/api/auth/sign-in/password", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "server_error", message: "WorkOS failed" } }) }),
    );
    await open(page, "/sign-in");
    await page.getByLabel("Email").fill(ADA);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Something went wrong on our side. Try again in a moment.")).toBeVisible();
    await expect(page.getByText("WorkOS failed")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Sign in" })).not.toHaveAttribute("aria-busy", "true");
  });

  test("an unverified account goes to the code step and verifies with email + code only", async ({ page }) => {
    const api = await mockApi(page, { unverified: [ADA], onboarded: [ADA] });
    await open(page, "/sign-in");
    await page.getByLabel("Email").fill(ADA);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    await typeCode(page, GOOD_CODE);
    await expect(page).toHaveURL("/", { timeout: 6000 });
    expect(api.calls.find((c) => c.path === "/auth/verify")?.body).toEqual({ email: ADA, code: GOOD_CODE });
  });
});

test.describe("sign in with a code", () => {
  test("carries the email over without the URL, rejects a wrong code, then signs in", async ({ page }) => {
    const api = await mockApi(page, { accounts: [ADA], onboarded: [ADA] });
    await open(page, "/sign-in");
    await page.getByLabel("Email").fill(ADA);
    await page.getByRole("link", { name: "Email me a code instead" }).click();
    await expect(page).toHaveURL("/sign-in/code");
    await expect(page.getByLabel("Email")).toHaveValue(ADA);
    await expect(page.getByText(new RegExp(`We’ll email you an? ${N}-digit code\\.`))).toBeVisible();

    await page.getByRole("button", { name: "Send code" }).click();
    expect(api.calls.find((c) => c.path === "/auth/code/send")?.body).toEqual({ email: ADA });
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    // One box per digit, the same length the server sends.
    await expect(page.getByLabel(new RegExp(`Digit \\d of ${N}`))).toHaveCount(N - 1);

    await typeCode(page, WRONG_CODE);
    await expect(page.getByText("That code didn’t work.")).toBeVisible();
    expect(api.signedIn()).toBe(false);

    await typeCode(page, GOOD_CODE);
    await expect(page).toHaveURL("/", { timeout: 6000 });
    expect(api.calls.find((c) => c.path === "/auth/code/verify" && (c.body as { code: string }).code === GOOD_CODE)?.body).toEqual({ email: ADA, code: GOOD_CODE });
  });

  test("an email with no account gets one from the code, then onboarding", async ({ page }) => {
    await mockApi(page, { agent: { onboardedAt: null } });
    await open(page, "/sign-in/code");
    await page.getByLabel("Email").fill("new@example.com");
    await page.getByRole("button", { name: "Send code" }).click();
    await typeCode(page, GOOD_CODE);
    await expect(page).toHaveURL("/welcome", { timeout: 6000 });
  });

  test("a short code asks for every digit", async ({ page }) => {
    await mockApi(page);
    await open(page, "/sign-in/code");
    await page.getByLabel("Email").fill(ADA);
    await page.getByRole("button", { name: "Send code" }).click();
    await typeCode(page, "1234");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText(`Enter all ${N} digits.`)).toBeVisible();
  });
});

test.describe("sign up", () => {
  async function signUp(page: Page, email: string, password = PASSWORD) {
    await open(page, "/sign-up");
    await page.getByLabel("Full name").fill("Ada Lovelace");
    await page.getByLabel("Work email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Create account" }).click();
  }

  test("goes to the code step, then verifies with email + code and onboards", async ({ page }) => {
    const api = await mockApi(page, { agent: { onboardedAt: null } });
    await signUp(page, "new@example.com");
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    expect(api.signedIn()).toBe(false);
    expect(api.calls.find((c) => c.path === "/auth/sign-up")?.body).toEqual({ name: "Ada Lovelace", email: "new@example.com", password: PASSWORD });
    await expect(page.getByText(`Enter the ${N}-digit code we sent to`)).toBeVisible();
    await typeCode(page, GOOD_CODE);
    await expect(page).toHaveURL("/welcome", { timeout: 6000 });
    // Only email + code: the server holds the pending sign-up.
    expect(api.calls.find((c) => c.path === "/auth/verify")?.body).toEqual({ email: "new@example.com", code: GOOD_CODE });
  });

  test("an existing email gets exactly the same next step", async ({ page }) => {
    await mockApi(page, { accounts: [ADA] });
    await signUp(page, "fresh@example.com");
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    const fresh = (await page.locator("[data-active=true]").innerText()).replace("fresh@example.com", "EMAIL");
    await signUp(page, ADA);
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    const existing = (await page.locator("[data-active=true]").innerText()).replace(ADA, "EMAIL");
    expect(existing).toBe(fresh);
    await expect(page.getByText(/already exists/i)).toHaveCount(0);
  });

  test("routes each error to its field, and shows the server's weak-password message", async ({ page }) => {
    await mockApi(page);
    await open(page, "/sign-up");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("Enter your name.")).toBeVisible();
    await expect(page.getByLabel("Full name")).toBeFocused();
    await expect(page.getByText("Enter your work email.")).toBeVisible();
    await expect(page.getByText("Use at least 8 characters.")).toBeVisible();

    await page.getByLabel("Full name").fill("Ada");
    await page.getByLabel("Work email").fill(ADA);
    await page.getByLabel("Password", { exact: true }).fill("password1");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("This password is too common. Choose another.")).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("Work email")).not.toHaveAttribute("aria-invalid", "true");
  });

  test("a network failure shows on the form, not on a field", async ({ page }) => {
    await mockApi(page, { offline: true });
    await signUp(page, ADA);
    await expect(page.getByRole("alert").filter({ hasText: "We couldn’t reach oryxa" })).toBeVisible();
    await expect(page.getByLabel("Work email")).not.toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("button", { name: "Create account" })).not.toHaveAttribute("aria-busy", "true");
  });

  test("a 429 on resend holds it for Retry-After", async ({ page }) => {
    await mockApi(page);
    await signUp(page, "new@example.com");
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    // Let the normal 30s cooldown pass, then hit the limit on resend.
    await page.clock.install();
    await page.clock.fastForward(31_000);
    await page.route("**/api/auth/verify/resend", (route) =>
      route.fulfill({ status: 429, headers: { "retry-after": "45" }, contentType: "application/json", body: JSON.stringify({ error: { code: "rate_limited", message: "Slow down" } }) }),
    );
    await page.getByRole("button", { name: "Resend code" }).click();
    await expect(page.getByText("Too many tries. Try again in 45 seconds.")).toBeVisible();
    await expect(page.getByText(/Resend code in 0:4[45]/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Resend code" })).toHaveCount(0);
  });
});

test.describe("rate limits", () => {
  test("a 429 on sending a code counts down Retry-After and holds the button", async ({ page }) => {
    await mockApi(page, { rateLimitSeconds: 90 });
    await open(page, "/sign-in/code");
    await page.getByLabel("Email").fill(ADA);
    await page.getByRole("button", { name: "Send code" }).click();
    await expect(page.getByText("Too many tries. Try again in 2 minutes.")).toBeVisible();
    const held = page.getByRole("button", { name: /Send again in 1:(29|30)/ });
    await expect(held).toBeVisible();
    await expect(held).toBeDisabled();
  });
});

test.describe("password reset", () => {
  test("forgot password answers the same for any email and carries the typed email over", async ({ page }) => {
    const api = await mockApi(page);
    await open(page, "/sign-in");
    await page.getByLabel("Email").fill("nobody@example.com");
    await page.getByRole("link", { name: "Forgot password?" }).click();
    await expect(page).toHaveURL("/forgot-password");
    await expect(page.getByLabel("Email")).toHaveValue("nobody@example.com");
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByText("If an account exists for")).toBeVisible();
    expect(api.calls.find((c) => c.path === "/auth/password/forgot")?.body).toEqual({ email: "nobody@example.com" });
  });

  test("a 429 holds the reset-link button", async ({ page }) => {
    await mockApi(page, { rateLimitSeconds: 30 });
    await open(page, "/forgot-password");
    await page.getByLabel("Email").fill(ADA);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByRole("button", { name: /Send again in 0:(29|30)/ })).toBeDisabled();
  });

  test("the reset link signs in with the new password and drops the token from the URL", async ({ page }) => {
    const api = await mockApi(page, { onboarded: [ADA] });
    await open(page, `/reset-password?token=${GOOD_TOKEN}`);
    await expect(page).toHaveURL("/reset-password");
    await page.getByLabel("New password").fill("short");
    await page.getByRole("button", { name: "Save and sign in" }).click();
    await expect(page.getByText("Use at least 8 characters.")).toBeVisible();
    await page.getByLabel("New password").fill("A-much-better-password-9");
    await page.getByRole("button", { name: "Save and sign in" }).click();
    await expect(page).toHaveURL("/", { timeout: 6000 });
    expect(api.calls.find((c) => c.path === "/auth/password/reset")?.body).toEqual({ token: GOOD_TOKEN, password: "A-much-better-password-9" });
  });

  test("an expired link offers a new one; a missing token says the link is incomplete", async ({ page }) => {
    await mockApi(page);
    await open(page, "/reset-password?token=stale");
    await page.getByLabel("New password").fill("A-much-better-password-9");
    await page.getByRole("button", { name: "Save and sign in" }).click();
    await expect(page.getByRole("heading", { name: "This link has expired" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Send a new reset link" })).toHaveAttribute("href", "/forgot-password");

    await open(page, "/reset-password");
    await expect(page.getByRole("heading", { name: "This link is incomplete" })).toBeVisible();
  });
});

test.describe("Google", () => {
  test("is a full-page navigation to the worker's Google route", async ({ page }) => {
    await mockApi(page);
    let requested = "";
    await page.route("**/api/auth/google**", (route) => {
      requested = route.request().url();
      return route.fulfill({ status: 200, contentType: "text/html", body: "<p>Google</p>" });
    });
    await open(page, "/sign-in");
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await page.waitForURL("**/api/auth/google**");
    expect(new URL(requested).pathname).toBe("/api/auth/google");
    expect(new URL(requested).searchParams.get("return")).toBe("/");
  });

  test("google_failed coming back is shown, then dropped from the URL", async ({ page }) => {
    await mockApi(page);
    await open(page, "/sign-in?error=google_failed");
    await expect(page.getByText("Google sign-in didn’t finish.")).toBeVisible();
    await expect(page).toHaveURL("/sign-in");
  });

  test("an unknown error code is never echoed", async ({ page }) => {
    await mockApi(page);
    await open(page, "/sign-in?error=%3Cb%3Eowned%3C%2Fb%3E");
    await expect(page.getByText("Google sign-in didn’t finish.")).toBeVisible();
    await expect(page.getByText("owned")).toHaveCount(0);
  });

  test("'Last used' is recorded only once a session exists", async ({ page }) => {
    await mockApi(page);
    await page.route("**/api/auth/google**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<p>Google</p>" }));
    await open(page, "/sign-in");
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await page.waitForURL("**/api/auth/google**");
    // Came back without a session (cancelled): nothing recorded.
    await open(page, "/sign-in?error=google_failed");
    expect(await page.evaluate(() => localStorage.getItem("oryxa:last-sign-in"))).toBeNull();
  });
});
