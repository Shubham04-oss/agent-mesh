import { ipRateLimitKey, type LimitDecision } from "./auth-limits.js";
import type { Env } from "./env.js";

/** Better Auth routes that send or check an emailed code (relative to the Worker origin). */
const SEND_PATH = "/api/auth/email-otp/send-verification-otp";
const SIGN_UP_PATH = "/api/auth/sign-up/email"; // sends an email-verification code
const SIGN_IN_VERIFY_PATH = "/api/auth/sign-in/email-otp";
const EMAIL_VERIFY_PATH = "/api/auth/email-otp/verify-email";

/** Code types we email: sign-in codes and sign-up email verification. Others are out of scope. */
export type CodeType = "sign-in" | "email-verification";
const CODE_TYPES: readonly string[] = ["sign-in", "email-verification"];

export type SignInCodeEnv = Pick<Env, "ENVIRONMENT" | "EMAIL" | "EMAIL_FROM" | "AUTH_RATE_LIMITER">;

export function isEmailConfigured(env: SignInCodeEnv): boolean {
  return Boolean(env.EMAIL && env.EMAIL_FROM);
}

/**
 * Sends an emailed code. Uses the Cloudflare Email Service `send_email` binding when configured.
 * In development with no binding it logs the code so the flow can be tested locally; anywhere
 * else it fails closed and never logs the code.
 */
export async function sendSignInCode(
  env: SignInCodeEnv,
  email: string,
  code: string,
  type: CodeType = "sign-in",
): Promise<void> {
  const purpose = type === "sign-in" ? "sign-in" : "email verification";
  if (env.EMAIL && env.EMAIL_FROM) {
    await env.EMAIL.send({
      from: env.EMAIL_FROM,
      to: email,
      subject: `Your Agent Mesh ${purpose} code: ${code}`,
      text:
        `Your Agent Mesh ${purpose} code is ${code}\n\n` +
        "It expires in 5 minutes. If you didn't request it, you can ignore this email.",
    });
    return;
  }
  if (env.ENVIRONMENT === "development") {
    console.log(`[dev] ${purpose} code for ${email}: ${code}`);
    return;
  }
  throw new Error("Email sending is not configured: set the EMAIL send_email binding and EMAIL_FROM");
}

/** Per-email counters (one AuthLimiterDO per email in production). */
export interface EmailLimiter {
  trySend(): Promise<LimitDecision>;
  checkVerify(): Promise<LimitDecision>;
  recordVerify(ok: boolean): Promise<void>;
}

export interface EmailCodeGuardDeps {
  limiterFor(email: string): Promise<EmailLimiter> | EmailLimiter;
  /**
   * True when the email belongs to an unverified account whose stored password differs from
   * `password`. Verifying an email must also prove the password, so a password someone else
   * pre-registered for this address can never be verified into the account.
   */
  passwordMismatch(email: string, password: string): Promise<boolean>;
}

const json = (body: unknown, status: number, headers?: Record<string, string>) =>
  Response.json(body, { status, headers });

const tooMany = (retryAfterMs: number) =>
  json({ error: "Too many requests, try again later" }, 429, {
    "retry-after": String(Math.max(1, Math.ceil(retryAfterMs / 1000))),
  });

// Same body Better Auth returns for a wrong code, so a password mismatch is indistinguishable.
const invalidCode = () => json({ message: "Invalid OTP", code: "INVALID_OTP" }, 400);

/**
 * Wraps the Better Auth handler for routes that send or check emailed codes:
 * - only sign-in and email-verification codes; 503 outside development without an email provider;
 * - per-IP limit (Cloudflare rate-limit binding; IPv6 grouped by /64; per location);
 * - per-email limits on sends and failed verifications (global, see auth-limits.ts);
 * - verify-email must carry the account's password.
 * Responses never depend on whether an account exists for the email.
 */
export async function handleEmailCodeRequest(
  env: SignInCodeEnv,
  request: Request,
  deps: EmailCodeGuardDeps,
  next: () => Promise<Response>,
): Promise<Response> {
  const path = new URL(request.url).pathname;
  const isSend = path === SEND_PATH || path === SIGN_UP_PATH;
  const isVerify = path === SIGN_IN_VERIFY_PATH || path === EMAIL_VERIFY_PATH;
  if (request.method !== "POST" || (!isSend && !isVerify)) return next();

  let body: { email?: unknown; type?: unknown; password?: unknown };
  try {
    body = (await request.clone().json()) as typeof body;
  } catch {
    return json({ error: "Invalid request body" }, 400);
  }

  if (path === SEND_PATH && !CODE_TYPES.includes(String(body.type))) {
    return json({ error: "Unsupported code type" }, 400);
  }
  if (isSend && !isEmailConfigured(env) && env.ENVIRONMENT !== "development") {
    return json({ error: "Email sign-in is not configured" }, 503);
  }

  const ip = ipRateLimitKey(request.headers.get("cf-connecting-ip") ?? "unknown");
  const { success } = await env.AUTH_RATE_LIMITER.limit({ key: `otp-${isSend ? "send" : "verify"}:ip:${ip}` });
  if (!success) return tooMany(60_000);

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email) return next(); // Better Auth rejects the request itself.
  const limiter = await deps.limiterFor(email);

  if (isSend) {
    const decision = await limiter.trySend();
    return decision.allowed ? next() : tooMany(decision.retryAfterMs);
  }

  const check = await limiter.checkVerify();
  if (!check.allowed) return tooMany(check.retryAfterMs);

  if (path === EMAIL_VERIFY_PATH) {
    if (typeof body.password !== "string" || !body.password) {
      return json({ error: "password is required to verify an email" }, 400);
    }
    if (await deps.passwordMismatch(email, body.password)) {
      await limiter.recordVerify(false);
      return invalidCode();
    }
  }

  const response = await next();
  if (response.status === 200) await limiter.recordVerify(true);
  else if (response.status === 400 || response.status === 403) await limiter.recordVerify(false);
  return response;
}
