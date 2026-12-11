import { afterEach, describe, expect, it, vi } from "vitest";
import { decideSend, decideVerify, emptyLimitState, recordVerify, type LimitState } from "./auth-limits.js";
import {
  handleEmailCodeRequest,
  sendSignInCode,
  type EmailCodeGuardDeps,
  type EmailLimiter,
  type SignInCodeEnv,
} from "./sign-in-code.js";

/** In-memory stand-in for AuthLimiterDO, using the same pure limit logic. */
function memoryLimiter(): EmailLimiter & { state: LimitState } {
  const l = {
    state: emptyLimitState(),
    async trySend() {
      const { state, ...d } = decideSend(l.state, Date.now());
      l.state = state;
      return d;
    },
    async checkVerify() {
      return decideVerify(l.state, Date.now());
    },
    async recordVerify(ok: boolean) {
      l.state = recordVerify(l.state, ok, Date.now());
    },
  };
  return l;
}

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

function fakeDeps(opts: { mismatch?: boolean } = {}) {
  const limiters = new Map<string, ReturnType<typeof memoryLimiter>>();
  const deps: EmailCodeGuardDeps = {
    limiterFor: (email) => {
      if (!limiters.has(email)) limiters.set(email, memoryLimiter());
      return limiters.get(email)!;
    },
    passwordMismatch: vi.fn(async () => opts.mismatch ?? false),
  };
  return { deps, limiters };
}

function fakeEmailBinding() {
  const send = vi.fn(async () => ({ messageId: "m_1" }));
  return { binding: { send } as unknown as NonNullable<SignInCodeEnv["EMAIL"]>, send };
}

const BASE = "https://cloud.test/api/auth";
const SEND = `${BASE}/email-otp/send-verification-otp`;
const SIGN_UP = `${BASE}/sign-up/email`;
const SIGN_IN = `${BASE}/sign-in/email-otp`;
const VERIFY_EMAIL = `${BASE}/email-otp/verify-email`;

function post(url: string, body: unknown, ip = "203.0.113.7") {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const ok = () => Promise.resolve(Response.json({ ok: true }));
const wrongCode = () =>
  Promise.resolve(Response.json({ message: "Invalid OTP", code: "INVALID_OTP" }, { status: 400 }));

afterEach(() => vi.restoreAllMocks());

describe("sendSignInCode", () => {
  it("emails the code through the send_email binding when configured", async () => {
    const { binding, send } = fakeEmailBinding();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { env } = fakeEnv({ EMAIL: binding, EMAIL_FROM: "Agent Mesh <login@example.com>" });

    await sendSignInCode(env, "user@example.com", "12345678");
    await sendSignInCode(env, "user@example.com", "87654321", "email-verification");

    expect(send).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        from: "Agent Mesh <login@example.com>",
        to: "user@example.com",
        subject: expect.stringContaining("sign-in"),
        text: expect.stringContaining("12345678"),
      }),
    );
    expect(send).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ subject: expect.stringContaining("email verification") }),
    );
    expect(log).not.toHaveBeenCalled();
  });

  it("logs the code in development when no provider is configured", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { env } = fakeEnv({ ENVIRONMENT: "development" });
    await sendSignInCode(env, "dev@example.com", "65432100");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("65432100"));
  });

  it("fails closed outside development without logging the code", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { env } = fakeEnv({ ENVIRONMENT: "production" });
    await expect(sendSignInCode(env, "user@example.com", "11122233")).rejects.toThrow(/not configured/);
    expect(log).not.toHaveBeenCalled();
  });
});

describe("ENVIRONMENT fails safe", () => {
  // Only an exact "development" enables dev behaviour; unset or misspelled counts as production.
  for (const value of [undefined, "", "Development", "dev"]) {
    it(`treats ENVIRONMENT=${JSON.stringify(value)} as production`, async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const { env } = fakeEnv({ ENVIRONMENT: value as unknown as string });
      const { deps } = fakeDeps();

      await expect(sendSignInCode(env, "user@example.com", "42424242")).rejects.toThrow(/not configured/);
      expect(log).not.toHaveBeenCalled();
      for (const url of [SEND, SIGN_UP]) {
        const res = await handleEmailCodeRequest(env, post(url, { email: "a@b.co", type: "sign-in" }), deps, ok);
        expect(res.status).toBe(503);
      }
    });
  }
});

describe("handleEmailCodeRequest", () => {
  const dev = () => fakeEnv({ ENVIRONMENT: "development" });

  it("passes other auth routes straight through", async () => {
    const { env, limitKeys } = fakeEnv();
    const next = vi.fn(ok);
    const res = await handleEmailCodeRequest(env, post(`${BASE}/sign-in/email`, { email: "a@b.co" }), fakeDeps().deps, next);
    expect(res.status).toBe(200);
    expect(next).toHaveBeenCalledOnce();
    expect(limitKeys).toEqual([]);
  });

  it("only allows sign-in and email-verification codes", async () => {
    const { env } = dev();
    const { deps } = fakeDeps();
    for (const type of ["forget-password", "change-email", undefined]) {
      const res = await handleEmailCodeRequest(env, post(SEND, { email: "a@b.co", type }), deps, ok);
      expect(res.status).toBe(400);
    }
    for (const type of ["sign-in", "email-verification"]) {
      const res = await handleEmailCodeRequest(env, post(SEND, { email: "a@b.co", type }), deps, ok);
      expect(res.status).toBe(200);
    }
  });

  it("caps sends per email at 5 per 15 minutes across send-code and sign-up, from any IP", async () => {
    const { env } = dev();
    const { deps } = fakeDeps();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const url = i % 2 ? SIGN_UP : SEND;
      const req = post(url, { email: "Victim@Example.com ", type: "sign-in", password: "x" }, `198.51.100.${i}`);
      statuses.push((await handleEmailCodeRequest(env, req, deps, ok)).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it("counts failed verifications per email and does not reset them when a new code is sent", async () => {
    const { env } = dev();
    const { deps, limiters } = fakeDeps();
    for (let i = 0; i < 5; i++) {
      expect((await handleEmailCodeRequest(env, post(SIGN_IN, { email: "v@x.co", otp: "0" }), deps, wrongCode)).status).toBe(400);
    }
    // A fresh code does not clear the failures: the next attempt is in backoff.
    expect((await handleEmailCodeRequest(env, post(SEND, { email: "v@x.co", type: "sign-in" }), deps, ok)).status).toBe(200);
    const blocked = await handleEmailCodeRequest(env, post(SIGN_IN, { email: "v@x.co", otp: "1" }), deps, ok);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(limiters.get("v@x.co")!.state.failures).toHaveLength(5);
  });

  it("resets failures after a successful verification", async () => {
    const { env } = dev();
    const { deps, limiters } = fakeDeps();
    await handleEmailCodeRequest(env, post(SIGN_IN, { email: "u@x.co", otp: "0" }), deps, wrongCode);
    await handleEmailCodeRequest(env, post(SIGN_IN, { email: "u@x.co", otp: "1" }), deps, ok);
    expect(limiters.get("u@x.co")!.state.failures).toEqual([]);
  });

  it("requires the account password on verify-email and rejects a mismatch like a wrong code", async () => {
    const { env } = dev();
    const missing = await handleEmailCodeRequest(env, post(VERIFY_EMAIL, { email: "a@b.co", otp: "1" }), fakeDeps().deps, ok);
    expect(missing.status).toBe(400);

    const { deps, limiters } = fakeDeps({ mismatch: true });
    const next = vi.fn(ok);
    const res = await handleEmailCodeRequest(
      env,
      post(VERIFY_EMAIL, { email: "a@b.co", otp: "12345678", password: "not-the-one" }),
      deps,
      next,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ message: "Invalid OTP", code: "INVALID_OTP" });
    expect(next).not.toHaveBeenCalled();
    expect(limiters.get("a@b.co")!.state.failures).toHaveLength(1);
  });

  it("keys the per-IP limit by /64 for IPv6", async () => {
    const { env, limitKeys } = dev();
    const { deps } = fakeDeps();
    await handleEmailCodeRequest(env, post(SEND, { email: "a@b.co", type: "sign-in" }, "2001:db8:1:2:aaaa::1"), deps, ok);
    await handleEmailCodeRequest(env, post(SEND, { email: "b@b.co", type: "sign-in" }, "2001:db8:1:2:ffff:1:2:3"), deps, ok);
    expect(limitKeys).toEqual(["otp-send:ip:2001:db8:1:2::/64", "otp-send:ip:2001:db8:1:2::/64"]);
  });

  it("returns 429 when the per-IP limiter refuses", async () => {
    const { env } = dev();
    vi.mocked(env.AUTH_RATE_LIMITER.limit).mockResolvedValueOnce({ success: false });
    const res = await handleEmailCodeRequest(env, post(SIGN_IN, { email: "a@b.co", otp: "1" }), fakeDeps().deps, ok);
    expect(res.status).toBe(429);
  });

  it("leaves the body readable for Better Auth and rejects malformed bodies", async () => {
    const { env } = dev();
    const req = post(SEND, { email: "a@b.co", type: "sign-in" });
    await handleEmailCodeRequest(env, req, fakeDeps().deps, async () => {
      expect(await req.json()).toEqual({ email: "a@b.co", type: "sign-in" });
      return Response.json({});
    });
    expect((await handleEmailCodeRequest(env, post(SEND, "{not json"), fakeDeps().deps, ok)).status).toBe(400);
  });
});
