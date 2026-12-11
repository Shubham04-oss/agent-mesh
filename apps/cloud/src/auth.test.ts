import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/pg-proxy";
import { emailOTP } from "better-auth/plugins";
import { schema, type MeshDb } from "@agent-mesh/db";
import { createAuth, DISABLED_EMAIL_OTP_PATHS } from "./auth.js";
import type { Env } from "./env.js";

/** Real Better Auth handler on a fake Postgres that answers every query with no rows. */
function authHandler() {
  const db = drizzle(async () => ({ rows: [] }), { schema }) as unknown as MeshDb;
  const env = {
    ENVIRONMENT: "production",
    BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789",
    BETTER_AUTH_URL: "http://localhost:8787",
    WEB_ORIGIN: "http://localhost:5173",
  } as Env;
  const auth = createAuth(env, db);
  return (path: string, body: unknown) =>
    auth.handler(
      new Request(`http://localhost:8787/api/auth${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:5173" },
        body: JSON.stringify(body),
      }),
    );
}

const ENABLED_EMAIL_OTP_PATHS = [
  "/email-otp/send-verification-otp",
  "/sign-in/email-otp",
  "/email-otp/verify-email",
];

describe("email code routes", () => {
  it("disables password reset and change-email routes with 404", async () => {
    const post = authHandler();
    const res = await post("/email-otp/reset-password", {
      email: "victim@example.com",
      otp: "12345678",
      password: "attacker-password-123",
    });
    expect(res.status).toBe(404);

    for (const path of DISABLED_EMAIL_OTP_PATHS) {
      expect((await post(path, { email: "victim@example.com" })).status, path).toBe(404);
    }
  });

  it("keeps sign-in by code reachable", async () => {
    const post = authHandler();
    const res = await post("/sign-in/email-otp", { email: "user@example.com", otp: "12345678" });
    expect(res.status).not.toBe(404);
  });

  it("leaves no emailOTP route enabled besides send-code, sign-in and verify-email", () => {
    const plugin = emailOTP({ sendVerificationOTP: async () => {} });
    // Endpoints without a path (createVerificationOTP, getVerificationOTP) are server-only, not HTTP routes.
    const mounted = Object.values(plugin.endpoints)
      .map((e) => e.path as string | undefined)
      .filter((p): p is string => Boolean(p));
    const unexpected = mounted.filter(
      (p) => !ENABLED_EMAIL_OTP_PATHS.includes(p) && !(DISABLED_EMAIL_OTP_PATHS as readonly string[]).includes(p),
    );
    expect(unexpected).toEqual([]);
  });
});
