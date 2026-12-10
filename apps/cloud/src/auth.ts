import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { organization } from "better-auth/plugins";
import { createDb, schema, type MeshDb } from "@agent-mesh/db";
import type { Env } from "./env.js";
import { personalWorkspaceHooks } from "./personal-workspace.js";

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
    // Personal workspace on sign-up + active organization on every new session.
    databaseHooks: personalWorkspaceHooks(db),
    plugins: [
      organization({
        teams: {
          enabled: true,
        },
      }),
    ],
  });
}
