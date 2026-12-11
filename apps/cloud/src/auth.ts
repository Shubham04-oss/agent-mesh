import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { emailOTP, organization } from "better-auth/plugins";
import { createDb, schema, type MeshDb } from "@agent-mesh/db";
import { EMAIL_CODE_LENGTH } from "@agent-mesh/shared";
import type { Env } from "./env.js";
import { personalWorkspaceHooks } from "./personal-workspace.js";
import { sendSignInCode } from "./sign-in-code.js";

/**
 * Better Auth configured for Cloudflare Workers + AWS RDS Postgres (via Hyperdrive).
 * Supports Organizations & Teams natively; Enterprise OIDC / WorkOS hooks plug into
 * `ssoProvider` and `organization.workosOrganizationId` without changing sessions.
 */
export function createDbFromEnv(env: Env) {
  const connectionString = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("Missing HYPERDRIVE binding or DATABASE_URL");
  }
  return createDb(connectionString);
}

/** Runs fn with a request-scoped Postgres pool and always closes it. */
export async function withDb<T>(env: Env, fn: (db: MeshDb) => Promise<T>): Promise<T> {
  const db = createDbFromEnv(env);
  try {
    return await fn(db);
  } finally {
    await db.$client.end();
  }
}

/** emailOTP routes other than sending a code, signing in with it, and verifying a sign-up. */
export const DISABLED_EMAIL_OTP_PATHS = [
  "/email-otp/check-verification-otp",
  "/email-otp/request-password-reset",
  "/forget-password/email-otp",
  "/email-otp/reset-password",
  "/email-otp/request-email-change",
  "/email-otp/change-email",
] as const;

export function createAuth(env: Env, db: MeshDb) {
  // Development skips email verification for password sign-ups (and treats new users as
  // verified) so the dev quick sign-in and scripts/e2e-playground.ts work without email.
  const isDevelopment = env.ENVIRONMENT === "development";

  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: (env.WEB_ORIGIN ?? "")
      .split(",")
      .map((o) => o.trim())
      .filter(Boolean),
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        organization: schema.organization,
        member: schema.member,
        team: schema.team,
        teamMember: schema.teamMember,
        invitation: schema.invitation,
      },
    }),
    // Password sign-up creates an unverified user and emails an 8-digit email-verification code; no
    // session exists until POST /email-otp/verify-email (email, otp and the same password) succeeds.
    // The sign-up response is the same whether or not the email already has an account.
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: !isDevelopment,
    },
    emailVerification: {
      autoSignInAfterVerification: true,
    },
    // Google sign-in is only enabled when both credentials are set. Callback:
    // <BETTER_AUTH_URL>/api/auth/callback/google. Google links to an existing account with the
    // same email only when that account's email is verified (Better Auth defaults). Password
    // sign-ups are verified by code before they can sign in, so they link; an account that was
    // never verified does not, and Google sign-in then fails with "account not linked".
    socialProviders:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
        : {},
    // emailOTP also mounts password-reset and change-email routes. Those flows are out of scope and
    // would let anyone guess an unsent reset code, so they are turned off (404).
    disabledPaths: [...DISABLED_EMAIL_OTP_PATHS],
    // Personal workspace + active organization for verified users only.
    databaseHooks: personalWorkspaceHooks(db, { autoVerifyNewUsers: isDevelopment }),
    plugins: [
      // Sign in with a one-time code sent by email (8 digits, 5 min expiry, 3 attempts per code).
      emailOTP({
        otpLength: EMAIL_CODE_LENGTH,
        expiresIn: 300,
        allowedAttempts: 3,
        storeOTP: "hashed",
        // Sign-up email verification uses these codes too (POST /email-otp/verify-email).
        overrideDefaultEmailVerification: true,
        async sendVerificationOTP({ email, otp, type }) {
          // Password reset and change-email codes are out of scope (their routes are disabled).
          if (type !== "sign-in" && type !== "email-verification") return;
          await sendSignInCode(env, email, otp, type);
        },
      }),
      organization({
        teams: {
          enabled: true,
        },
      }),
    ],
  });
}
