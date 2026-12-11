import { expect, test } from "@playwright/test";
import { EMAIL_CODE_LENGTH } from "@agent-mesh/shared/auth";
import { GOOD_CODE, PASSWORD, mockApi, open, typeCode } from "./mock-api";

const N = EMAIL_CODE_LENGTH;

const ADA = "ada@example.com";

test.describe("sign in with a password", () => {
  test("signs in and takes the jump into the workspace", async ({ page }) => {
    const api = await mockApi(page, { accounts: [ADA] });
    await open(page, "/sign-in");
    await page.getByLabel("Email").fill(ADA);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/", { timeout: 6000 });
    expect(api.signedIn()).toBe(true);
  });

  test("a wrong password and an unknown email get the same error, under the password", async ({ page }) => {
    await mockApi(page, { accounts: [ADA] });
    const errorFor = async (email: string) => {
      await open(page, "/sign-in");
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password", { exact: true }).fill("wrong-password");
      await page.getByRole("button", { name: "Sign in" }).click();
      const message = page.locator("#sign-in-password-message");
      await expect(message).toContainText("That email and password don’t match.");
      return message.innerText();
    };
    const wrongPassword = await errorFor(ADA);
    const noAccount = await errorFor("nobody@example.com");
    expect(noAccount).toBe(wrongPassword);
    // No account: offered sign-up, and the email is not put in the URL.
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
    expect(api.calls.filter((c) => c.path === "/auth/sign-in/email")).toHaveLength(0);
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
});

test.describe("sign in with a code", () => {
  test("carries the email over without the URL, rejects a wrong code, then signs in", async ({ page }) => {
    const api = await mockApi(page);
    await open(page, "/sign-in");
    await page.getByLabel("Email").fill(ADA);
    await page.getByRole("link", { name: "Email me a code instead" }).click();
    await expect(page).toHaveURL("/sign-in/code");
    await expect(page.getByLabel("Email")).toHaveValue(ADA);
    await expect(page.getByText(`We’ll email you an ${N}-digit code.`)).toBeVisible();

    await page.getByRole("button", { name: "Send code" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    // EMAIL_CODE_LENGTH boxes, the same length the server sends.
    await expect(page.getByLabel(new RegExp(`Digit \\d of ${N}`))).toHaveCount(N - 1);

    await typeCode(page, "111122223".slice(0, N));
    await expect(page.getByText("That code didn’t work.")).toBeVisible();
    expect(api.signedIn()).toBe(false);

    await typeCode(page, GOOD_CODE);
    await expect(page).toHaveURL("/", { timeout: 6000 });
  });

  test("a short code asks for all the digits", async ({ page }) => {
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
  async function signUp(page: import("@playwright/test").Page, email: string) {
    await open(page, "/sign-up");
    await page.getByLabel("Full name").fill("Ada Lovelace");
    await page.getByLabel("Work email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  }

  test("goes to the code step, then verifies and signs in", async ({ page }) => {
    const api = await mockApi(page);
    await signUp(page, "new@example.com");
    expect(api.signedIn()).toBe(false);
    await expect(page.getByText(`Enter the ${N}-digit code we sent to`)).toBeVisible();
    await typeCode(page, GOOD_CODE);
    await expect(page).toHaveURL(/\/(welcome)?$/, { timeout: 6000 });
    expect(api.calls.some((c) => c.path === "/auth/email-otp/verify-email")).toBe(true);
  });

  test("verification sends the sign-up password with the code, and keeps it out of the URL and storage", async ({ page }) => {
    const api = await mockApi(page);
    await signUp(page, "new@example.com");
    expect(page.url()).not.toContain(encodeURIComponent(PASSWORD));
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    expect(stored).not.toContain(PASSWORD);
    await typeCode(page, GOOD_CODE);
    await expect(page).toHaveURL(/\/(welcome)?$/, { timeout: 6000 });
    expect(api.calls.find((c) => c.path === "/auth/email-otp/verify-email")?.body).toEqual({ email: "new@example.com", otp: GOOD_CODE, password: PASSWORD });
  });

  test("an existing email gets exactly the same next step", async ({ page }) => {
    await mockApi(page, { accounts: [ADA] });
    await signUp(page, "fresh@example.com");
    const fresh = (await page.locator("[data-active=true]").innerText()).replace("fresh@example.com", "EMAIL");
    await signUp(page, ADA);
    const existing = (await page.locator("[data-active=true]").innerText()).replace(ADA, "EMAIL");
    expect(existing).toBe(fresh);
    await expect(page.getByText(/already exists/i)).toHaveCount(0);
  });

  test("routes each error to its field", async ({ page }) => {
    await mockApi(page);
    await open(page, "/sign-up");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("Enter your name.")).toBeVisible();
    await expect(page.getByLabel("Full name")).toBeFocused();
    await expect(page.getByText("Enter your work email.")).toBeVisible();
    await expect(page.getByText("Use at least 8 characters.")).toBeVisible();

    // A server password error lands on the password field.
    await page.getByLabel("Full name").fill("Ada");
    await page.getByLabel("Work email").fill(ADA);
    await page.getByLabel("Password", { exact: true }).fill("x".repeat(129));
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("Work email")).not.toHaveAttribute("aria-invalid", "true");
  });

  test("a network failure shows on the form, not on a field", async ({ page }) => {
    await mockApi(page, { offline: true });
    await open(page, "/sign-up");
    await page.getByLabel("Full name").fill("Ada");
    await page.getByLabel("Work email").fill(ADA);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "We couldn’t reach oryxa" })).toBeVisible();
    await expect(page.getByLabel("Work email")).not.toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("button", { name: "Create account" })).not.toHaveAttribute("aria-busy", "true");
  });
});

test.describe("unverified accounts and rate limits", () => {
  test("signing in to an unverified account sends a fresh code and verifies it", async ({ page }) => {
    const api = await mockApi(page, { unverified: [ADA] });
    await open(page, "/sign-in");
    await page.getByLabel("Email").fill(ADA);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    expect(api.calls.find((c) => c.path === "/auth/email-otp/send-verification-otp")?.body).toEqual({ email: ADA, type: "email-verification" });
    await typeCode(page, GOOD_CODE);
    await expect(page).toHaveURL(/\/(welcome)?$/, { timeout: 6000 });
    expect(api.calls.find((c) => c.path === "/auth/email-otp/verify-email")?.body).toMatchObject({ email: ADA, password: PASSWORD });
  });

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

  test("a 429 on resending a verification code holds resend for Retry-After", async ({ page }) => {
    await mockApi(page);
    await open(page, "/sign-up");
    await page.getByLabel("Full name").fill("Ada");
    await page.getByLabel("Work email").fill("new@example.com");
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    // Let the normal 30s cooldown pass, then hit the limit on resend.
    await page.clock.install();
    await page.clock.fastForward(31_000);
    await page.route("**/api/auth/email-otp/send-verification-otp", (route) =>
      route.fulfill({ status: 429, headers: { "retry-after": "45" }, contentType: "application/json", body: "{}" }),
    );
    await page.getByRole("button", { name: "Resend code" }).click();
    await expect(page.getByText("Too many tries. Try again in 45 seconds.")).toBeVisible();
    await expect(page.getByText(/Resend code in 0:4[45]/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Resend code" })).toHaveCount(0);
  });
});

test.describe("Google", () => {
  test("an error coming back from Google is shown, then dropped from the URL", async ({ page }) => {
    await mockApi(page);
    await open(page, "/sign-in?error=access_denied");
    await expect(page.getByText("Google sign-in was cancelled.")).toBeVisible();
    await expect(page).toHaveURL("/sign-in");
  });

  test("an unknown error code is never echoed", async ({ page }) => {
    await mockApi(page);
    await open(page, "/sign-in?error=%3Cb%3Eowned%3C%2Fb%3E");
    await expect(page.getByText("Google sign-in didn’t finish.")).toBeVisible();
    await expect(page.getByText("owned")).toHaveCount(0);
  });
});
