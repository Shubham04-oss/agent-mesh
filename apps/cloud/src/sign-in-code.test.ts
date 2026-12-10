import { afterEach, describe, expect, it, vi } from "vitest";
import { guardSignInCodeRequest, sendSignInCode, type SignInCodeEnv } from "./sign-in-code.js";

function fakeEnv(overrides: Partial<SignInCodeEnv> = {}) {
  const limitKeys: string[] = [];
  const env: SignInCodeEnv = {
    ENVIRONMENT: "production",
    AUTH_RATE_LIMITER: {
      limit: vi.fn(async ({ key }: { key: string }) => {
        limitKeys.push(key);
        return { success: true };
      }),
    } as unknown as SignInCodeEnv["AUTH_RATE_LIMITER"],
    ...overrides,
  };
  return { env, limitKeys };
}

function fakeEmailBinding() {
  const send = vi.fn(async () => ({ messageId: "m_1" }));
  return { binding: { send } as unknown as NonNullable<SignInCodeEnv["EMAIL"]>, send };
}

const SEND_URL = "https://cloud.test/api/auth/email-otp/send-verification-otp";
const VERIFY_URL = "https://cloud.test/api/auth/sign-in/email-otp";

function post(url: string, body: unknown, ip = "203.0.113.7") {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

afterEach(() => vi.restoreAllMocks());

describe("sendSignInCode", () => {
  it("emails the code through the send_email binding when configured", async () => {
    const { binding, send } = fakeEmailBinding();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { env } = fakeEnv({ EMAIL: binding, EMAIL_FROM: "Agent Mesh <login@example.com>" });

    await sendSignInCode(env, "user@example.com", "123456");

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "Agent Mesh <login@example.com>",
        to: "user@example.com",
        text: expect.stringContaining("123456"),
      }),
    );
    expect(log).not.toHaveBeenCalled();
  });

  it("logs the code in development when no provider is configured", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { env } = fakeEnv({ ENVIRONMENT: "development" });

    await sendSignInCode(env, "dev@example.com", "654321");

    expect(log).toHaveBeenCalledWith(expect.stringContaining("654321"));
  });

  it("fails closed outside development without logging the code", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { env } = fakeEnv({ ENVIRONMENT: "production" });

    await expect(sendSignInCode(env, "user@example.com", "111222")).rejects.toThrow(
      /not configured/,
    );
    expect(log).not.toHaveBeenCalled();
  });
});

describe("ENVIRONMENT fails safe", () => {
  // Only an exact "development" enables dev behaviour; unset or misspelled counts as production.
  for (const value of [undefined, "", "Development", "dev"]) {
    it(`treats ENVIRONMENT=${JSON.stringify(value)} as production`, async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const { env } = fakeEnv({ ENVIRONMENT: value as unknown as string });

      await expect(sendSignInCode(env, "user@example.com", "424242")).rejects.toThrow(/not configured/);
      expect(log).not.toHaveBeenCalled();
      const res = await guardSignInCodeRequest(env, post(SEND_URL, { email: "a@b.co", type: "sign-in" }));
      expect(res?.status).toBe(503);
    });
  }
});

describe("guardSignInCodeRequest", () => {
  it("ignores other auth routes", async () => {
    const { env, limitKeys } = fakeEnv();
    const res = await guardSignInCodeRequest(
      env,
      post("https://cloud.test/api/auth/sign-in/email", { email: "a@b.co" }),
    );
    expect(res).toBeNull();
    expect(limitKeys).toEqual([]);
  });

  it("only allows sign-in codes", async () => {
    const { env } = fakeEnv({ EMAIL: fakeEmailBinding().binding, EMAIL_FROM: "x@example.com" });
    for (const type of ["forget-password", "email-verification", "change-email", undefined]) {
      const res = await guardSignInCodeRequest(env, post(SEND_URL, { email: "a@b.co", type }));
      expect(res?.status).toBe(400);
    }
  });

  it("returns 503 outside development when email is not configured", async () => {
    const { env } = fakeEnv({ ENVIRONMENT: "production" });
    const res = await guardSignInCodeRequest(env, post(SEND_URL, { email: "a@b.co", type: "sign-in" }));
    expect(res?.status).toBe(503);
  });

  it("lets a sign-in send through in development without a provider", async () => {
    const { env } = fakeEnv({ ENVIRONMENT: "development" });
    const res = await guardSignInCodeRequest(env, post(SEND_URL, { email: "a@b.co", type: "sign-in" }));
    expect(res).toBeNull();
  });

  it("rate-limits per IP and per normalized email for send and verify", async () => {
    const { env, limitKeys } = fakeEnv({ ENVIRONMENT: "development" });
    await guardSignInCodeRequest(env, post(SEND_URL, { email: " User@Example.com ", type: "sign-in" }));
    await guardSignInCodeRequest(env, post(VERIFY_URL, { email: "user@example.com", otp: "000000" }));
    expect(limitKeys).toEqual([
      "otp-send:ip:203.0.113.7",
      "otp-send:email:user@example.com",
      "otp-verify:ip:203.0.113.7",
      "otp-verify:email:user@example.com",
    ]);
  });

  it("returns 429 when the limiter refuses", async () => {
    const { env } = fakeEnv({ ENVIRONMENT: "development" });
    vi.mocked(env.AUTH_RATE_LIMITER.limit).mockResolvedValueOnce({ success: false });
    const res = await guardSignInCodeRequest(env, post(VERIFY_URL, { email: "a@b.co", otp: "1" }));
    expect(res?.status).toBe(429);
  });

  it("does not consume the body Better Auth will read", async () => {
    const { env } = fakeEnv({ ENVIRONMENT: "development" });
    const req = post(SEND_URL, { email: "a@b.co", type: "sign-in" });
    await guardSignInCodeRequest(env, req);
    await expect(req.json()).resolves.toEqual({ email: "a@b.co", type: "sign-in" });
  });

  it("rejects a malformed body", async () => {
    const { env } = fakeEnv({ ENVIRONMENT: "development" });
    const res = await guardSignInCodeRequest(env, post(SEND_URL, "{not json"));
    expect(res?.status).toBe(400);
  });
});
