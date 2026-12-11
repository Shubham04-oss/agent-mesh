import type { Page, Route } from "@playwright/test";
import { EMAIL_CODE_LENGTH } from "@agent-mesh/shared/auth";

/**
 * A small in-page fake of the cloud worker's API, per the agreed WorkOS auth
 * contract (`/api/auth/*`: JSON, errors as `{ error: { code, message, field? } }`)
 * and the few app endpoints the pages read.
 *
 * - Codes are fixed: GOOD_CODE works, anything else is `invalid_code`.
 * - Sign-up answers `verify_email` for new and existing emails alike.
 * - A code sign-in for an email with no account creates it.
 * - The reset token GOOD_TOKEN works; any other is `invalid_code`.
 */
export const GOOD_CODE = "135792468024".slice(0, EMAIL_CODE_LENGTH);
export const WRONG_CODE = "111122223333".slice(0, EMAIL_CODE_LENGTH);
export const PASSWORD = "Correct-Horse-42!";
export const GOOD_TOKEN = "reset_tok_good";

export interface MockOptions {
  /** Emails with a verified account (password PASSWORD). */
  accounts?: string[];
  /** Accounts whose email was never verified (password sign-in answers verify_email). */
  unverified?: string[];
  /** Accounts that have been through onboarding (`onboarded: true` on signed_in). */
  onboarded?: string[];
  /** Code send / resend / forgot routes answer 429 with this Retry-After (seconds). */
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

const user = (email: string, name = "Test User") => ({ id: "user_test", email, name });

export async function mockApi(page: Page, options: MockOptions = {}): Promise<MockApi> {
  const verified = new Set(options.accounts ?? []);
  const unverified = new Set(options.unverified ?? []);
  const onboarded = new Set(options.onboarded ?? []);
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

  const json = (route: Route, status: number, body: unknown, headers?: Record<string, string>) =>
    route.fulfill({ status, contentType: "application/json", headers, body: JSON.stringify(body) });
  const fail = (route: Route, status: number, code: string, message: string, field?: string) =>
    json(route, status, { error: { code, message, ...(field ? { field } : {}) } });
  const tooMany = (route: Route) =>
    route.fulfill({
      status: 429,
      contentType: "application/json",
      headers: { "retry-after": String(options.rateLimitSeconds) },
      body: JSON.stringify({ error: { code: "rate_limited", message: "Too many requests" } }),
    });
  const signedIn = (route: Route, email: string) => {
    session = email;
    return json(route, 200, { status: "signed_in", user: user(email), onboarded: onboarded.has(email) });
  };
  const verifyEmail = (route: Route, email: string) => json(route, 200, { status: "verify_email", email });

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
      case "/auth/session":
        return session ? json(route, 200, { user: user(session), organizationId: "org_test" }) : fail(route, 401, "unauthorized", "Not signed in");
      case "/auth/sign-in/password":
        if (body.password !== PASSWORD || !(verified.has(body.email) || unverified.has(body.email)))
          // The same answer for a wrong password and an unknown email.
          return fail(route, 401, "invalid_credentials", "Email or password is incorrect.");
        if (unverified.has(body.email)) return verifyEmail(route, body.email);
        return signedIn(route, body.email);
      case "/auth/sign-up":
        if ((body.password ?? "").length > 128) return fail(route, 400, "weak_password", "Use at most 128 characters.", "password");
        if (body.password === "password1") return fail(route, 400, "weak_password", "This password is too common. Choose another.", "password");
        // Generic answer for new and existing emails alike; no session yet.
        if (!verified.has(body.email)) unverified.add(body.email);
        return verifyEmail(route, body.email);
      case "/auth/verify":
        if (body.code !== GOOD_CODE) return fail(route, 401, "invalid_code", "Invalid code", "code");
        unverified.delete(body.email);
        verified.add(body.email);
        return signedIn(route, body.email);
      case "/auth/verify/resend":
        if (options.rateLimitSeconds) return tooMany(route);
        return verifyEmail(route, body.email);
      case "/auth/code/send":
        if (options.rateLimitSeconds) return tooMany(route);
        return json(route, 200, { status: "code_sent" });
      case "/auth/code/verify":
        if (body.code !== GOOD_CODE) return fail(route, 401, "invalid_code", "Invalid code", "code");
        // No account yet: the code proves the address, so it creates one.
        verified.add(body.email);
        return signedIn(route, body.email);
      case "/auth/password/forgot":
        if (options.rateLimitSeconds) return tooMany(route);
        return json(route, 200, { status: "sent" });
      case "/auth/password/reset":
        if (body.token !== GOOD_TOKEN) return fail(route, 401, "invalid_code", "Invalid or expired link");
        if ((body.password ?? "").length < 8) return fail(route, 400, "weak_password", "Use at least 8 characters.", "password");
        return signedIn(route, "ada@example.com");
      case "/auth/sign-out":
        session = null;
        return json(route, 200, { status: "signed_out" });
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
