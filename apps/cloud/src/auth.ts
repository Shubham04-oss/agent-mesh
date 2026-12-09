import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { organization } from "better-auth/plugins";
import { createDb, schema } from "@agent-mesh/db";
import type { Env } from "./env.js";

/**
 * Better Auth configured for Cloudflare Workers + AWS RDS Postgres (via Hyperdrive).
 * Supports Organizations & Teams natively; Enterprise OIDC / WorkOS hooks plug into
 * `ssoProvider` and `organization.workosOrganizationId` without changing sessions.
 */
export function createAuth(env: Env) {
  const connectionString = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("Missing HYPERDRIVE binding or DATABASE_URL for Better Auth");
  }

  const db = createDb(connectionString);

  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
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
    plugins: [
      organization({
        teams: {
          enabled: true,
        },
      }),
    ],
  });
}
