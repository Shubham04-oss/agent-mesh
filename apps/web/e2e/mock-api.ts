import { EMAIL_CODE_LENGTH } from "@agent-mesh/shared/auth";
import type { Page, Route } from "@playwright/test";

/**
 * A small in-page fake of the cloud worker's API: Better Auth's endpoints
 * (password, email code, sign-up + email verification) and the few app
 * endpoints the pages read. Codes are fixed: GOOD_CODE works, anything else
 * is INVALID_OTP. Existing and new emails get the same sign-up answer, as the
 * server gives with requireEmailVerification.
 */
export const GOOD_CODE = "246813579".slice(0, EMAIL_CODE_LENGTH);
export const PASSWORD = "Correct-Horse-42!";

export interface MockOptions {
  /** Emails with an account (password PASSWORD). */
  accounts?: string[];
  /** Accounts whose email was never verified (sign-in answers 403 EMAIL_NOT_VERIFIED). */
  unverified?: string[];
  /** Code send/verify routes answer 429 with this Retry-After (seconds). */
  rateLimitSeconds?: number;
  /** Start signed in. */
  signedIn?: boolean;
  /** Make every auth call fail at the network level. */
  offline?: boolean;
  /** The personal agent /api/me/agent returns. */
  agent?: Record<string, unknown>;
  /** /api/me/agent answers with this status instead (e.g. 403: no active organization). */
  agentStatus?: number;
}

export interface MockApi {
  calls: { method: string; path: string; body: unknown }[];
  /** Toolkits Composio reports as connected for the agent. */
  connected: string[];
  agent: Record<string, unknown>;
  signedIn: () => boolean;
  setOffline: (offline: boolean) => void;
}

const user = (email: string) => ({
  id: "user_test",
  email,
  name: "Test User",
  emailVerified: true,
  image: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

export async function mockApi(page: Page, options: MockOptions = {}): Promise<MockApi> {
  const accounts = new Set([...(options.accounts ?? []), ...(options.unverified ?? [])]);
  const unverified = new Set(options.unverified ?? []);
  // Passwords given at sign-up, which verify-email must repeat.
  const pendingPasswords = new Map<string, string>();
  let session: string | null = options.signedIn ? "ada@example.com" : null;
  let offline = Boolean(options.offline);
  const calls: MockApi["calls"] = [];
  const connected: string[] = [];
  const agent = {
    id: "agent_test",
    name: "Test agent",
    avatar: "silver",
    approvalPolicy: "external_actions",
    onboardedAt: "2026-01-01T00:00:00.000Z",
    ...options.agent,
  };

  const json = (route: Route, status: number, body: unknown) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  const tooMany = (route: Route) =>
    route.fulfill({
      status: 429,
      contentType: "application/json",
      headers: { "retry-after": String(options.rateLimitSeconds) },
      body: JSON.stringify({ code: "TOO_MANY_REQUESTS", message: "Too many requests" }),
    });
  const signIn = (route: Route, email: string) => {
    session = email;
    return json(route, 200, { token: "tok_test", redirect: false, user: user(email) });
  };

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api/, "");
    let body: Record<string, string> = {};
    try {
      body = request.postDataJSON() ?? {};
    } catch {
      body = {};
    }
    calls.push({ method: request.method(), path, body });
    if (offline && path.startsWith("/auth/")) return route.abort("internetdisconnected");

    switch (path) {
      case "/auth/get-session":
        return json(route, 200, session ? { session: { id: "ses_test", userId: "user_test", activeOrganizationId: "org_test" }, user: user(session) } : null);
      case "/auth/sign-in/email":
        if (accounts.has(body.email) && body.password === PASSWORD) {
          if (unverified.has(body.email)) {
            pendingPasswords.set(body.email, PASSWORD);
            return json(route, 403, { code: "EMAIL_NOT_VERIFIED", message: "Email not verified" });
          }
          return signIn(route, body.email);
        }
        // The same answer for a wrong password and an unknown email.
        return json(route, 401, { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });
      case "/auth/email-otp/send-verification-otp":
        if (options.rateLimitSeconds) return tooMany(route);
        return json(route, 200, { success: true });
      case "/auth/sign-in/email-otp":
        if (body.otp === GOOD_CODE) return signIn(route, body.email);
        return json(route, 400, { code: "INVALID_OTP", message: "Invalid OTP" });
      case "/auth/sign-up/email":
        if ((body.password ?? "").length > 128) return json(route, 400, { code: "PASSWORD_TOO_LONG", message: "Password too long" });
        // Generic answer for new and existing emails alike; no session yet.
        if (!accounts.has(body.email)) pendingPasswords.set(body.email, body.password);
        return json(route, 200, { token: null, user: { ...user(body.email), emailVerified: false, name: body.name } });
      case "/auth/email-otp/verify-email":
        // The server requires the account's password along with the code.
        if (!body.password || pendingPasswords.get(body.email) !== body.password)
          return json(route, 400, { code: "INVALID_OTP", message: "Invalid OTP" });
        if (body.otp === GOOD_CODE) {
          session = body.email;
          return json(route, 200, { status: true, token: "tok_test", user: user(body.email) });
        }
        return json(route, 400, { code: "INVALID_OTP", message: "Invalid OTP" });
      case "/auth/sign-out":
        session = null;
        return json(route, 200, { success: true });
      case "/me/agent":
        if (!session) return json(route, 401, { error: "Unauthorized" });
        if (options.agentStatus) return json(route, options.agentStatus, { error: "No active organization" });
        if (request.method() === "PATCH") {
          Object.assign(agent, body, body.onboarded ? { onboardedAt: "2026-12-11T00:00:00.000Z" } : {});
          delete (agent as Record<string, unknown>).onboarded;
        }
        return json(route, 200, { agent });
      case "/agents":
        return json(route, 200, { agents: [agent], grants: [], teams: [] });
      case `/agents/${agent.id}/composio/toolkits`:
        return json(route, 200, { connected });
      case `/agents/${agent.id}/composio/connect`:
        // "OAuth" completes at once: the provider sends the user straight back.
        connected.push(body.toolkit);
        return json(route, 200, { redirectUrl: body.callbackUrl, connectedAccountId: "ca_test" });
      default:
        return json(route, 404, { error: "Not found in mock" });
    }
  });
  // The playground's websocket has nothing to talk to.
  await page.routeWebSocket("**/ws/**", (ws) => ws.close());

  return { calls, connected, agent, signedIn: () => session !== null, setOffline: (next) => (offline = next) };
}

/** Types a code into the OTP boxes (focus starts in the first). */
export async function typeCode(page: Page, code: string) {
  await page.getByRole("textbox", { name: /-digit code/ }).focus();
  await page.keyboard.type(code);
}

/** Opens a page and waits until React has hydrated it, so clicks reach the handlers. */
export async function open(page: Page, path: string) {
  await page.goto(path);
  await page.locator("html[data-hydrated]").waitFor({ state: "attached" });
}
