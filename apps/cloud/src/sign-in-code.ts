import type { Env } from "./env.js";

/** Better Auth email-OTP routes we expose (relative to /api/auth). */
const SEND_PATH = "/api/auth/email-otp/send-verification-otp";
const VERIFY_PATH = "/api/auth/sign-in/email-otp";

/**
 * Only `sign-in` codes are offered. The plugin can also issue codes for email verification and
 * password reset; those flows are out of scope, so they are rejected here and never emailed.
 */
export type SignInCodeEnv = Pick<Env, "ENVIRONMENT" | "EMAIL" | "EMAIL_FROM" | "AUTH_RATE_LIMITER">;

export function isEmailConfigured(env: SignInCodeEnv): boolean {
  return Boolean(env.EMAIL && env.EMAIL_FROM);
}

/**
 * Sends a sign-in code. Uses the Cloudflare Email Service `send_email` binding when configured.
 * In development with no binding it logs the code so the flow can be tested locally; anywhere
 * else it fails closed and never logs the code.
 */
export async function sendSignInCode(env: SignInCodeEnv, email: string, code: string): Promise<void> {
  if (env.EMAIL && env.EMAIL_FROM) {
    await env.EMAIL.send({
      from: env.EMAIL_FROM,
      to: email,
      subject: `Your Agent Mesh sign-in code: ${code}`,
      text:
        `Your Agent Mesh sign-in code is ${code}\n\n` +
        "It expires in 5 minutes. If you didn't try to sign in, you can ignore this email.",
    });
    return;
  }
  if (env.ENVIRONMENT === "development") {
    console.log(`[dev] sign-in code for ${email}: ${code}`);
    return;
  }
  throw new Error("Email sending is not configured: set the EMAIL send_email binding and EMAIL_FROM");
}

/**
 * Guards the email-code endpoints before Better Auth sees them: only sign-in codes, fail closed
 * when email is not configured outside development, and rate-limit per IP and per email.
 * Returns a Response to short-circuit with, or null to continue. Responses never depend on
 * whether an account exists for the email.
 */
export async function guardSignInCodeRequest(env: SignInCodeEnv, request: Request): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (request.method !== "POST" || (path !== SEND_PATH && path !== VERIFY_PATH)) return null;

  let body: { email?: unknown; type?: unknown };
  try {
    body = (await request.clone().json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  if (path === SEND_PATH) {
    if (body.type !== "sign-in") {
      return Response.json({ error: "Only sign-in codes are supported" }, { status: 400 });
    }
    if (!isEmailConfigured(env) && env.ENVIRONMENT !== "development") {
      return Response.json({ error: "Email sign-in is not configured" }, { status: 503 });
    }
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  const action = path === SEND_PATH ? "send" : "verify";
  for (const key of [`otp-${action}:ip:${ip}`, `otp-${action}:email:${email}`]) {
    const { success } = await env.AUTH_RATE_LIMITER.limit({ key });
    if (!success) {
      return Response.json({ error: "Too many requests, try again in a minute" }, { status: 429 });
    }
  }
  return null;
}
