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

/** emailOTP routes other than sending a sign-in code and signing in with it. */
export const DISABLED_EMAIL_OTP_PATHS = [
  "/email-otp/check-verification-otp",
  "/email-otp/verify-email",
  "/email-otp/request-password-reset",
  "/forget-password/email-otp",
  "/email-otp/reset-password",
  "/email-otp/request-email-change",
  "/email-otp/change-email",
] as const;

export function createAuth(env: Env, db: MeshDb) {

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
    emailAndPassword: {
      enabled: true,
    },
    // Google sign-in is only enabled when both credentials are set. Callback:
    // <BETTER_AUTH_URL>/api/auth/callback/google. Same-email accounts link only under Better
    // Auth's defaults (Google-verified email AND a locally verified user).
    socialProviders:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
        : {},
    // emailOTP also mounts password-reset, email-verification and change-email routes. Those flows
    // are out of scope and would let anyone guess an unsent reset code, so they are turned off (404).
    disabledPaths: [...DISABLED_EMAIL_OTP_PATHS],
    // Personal workspace on sign-up + active organization on every new session.
    databaseHooks: personalWorkspaceHooks(db),
    plugins: [
      // Sign in with a one-time code sent by email (8 digits, 5 min expiry, 3 attempts per code).
      emailOTP({
        otpLength: EMAIL_CODE_LENGTH,
        expiresIn: 300,
        allowedAttempts: 3,
        storeOTP: "hashed",
        async sendVerificationOTP({ email, otp, type }) {
          // Other code types (email verification, password reset) are out of scope.
          if (type !== "sign-in") return;
          await sendSignInCode(env, email, otp);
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
