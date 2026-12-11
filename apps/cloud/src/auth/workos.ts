import { WorkOS } from "@workos-inc/node";
import type { Env } from "../env.js";

/**
 * WorkOS client. Under wrangler the package's `workerd` export condition selects the SDK's
 * Worker build (fetch + WebCrypto); under Node (tests) the Node build. Tests replace this module.
 */
export type WorkOSClient = Pick<WorkOS, "userManagement" | "organizations" | "webhooks">;

export type WorkOSEnv = Pick<
  Env,
  "WORKOS_API_KEY" | "WORKOS_CLIENT_ID" | "WORKOS_COOKIE_PASSWORD" | "WORKOS_WEBHOOK_SECRET"
>;

/** True when the secrets needed for authentication are set (the webhook secret is separate). */
export function isWorkOSConfigured(env: WorkOSEnv): boolean {
  return Boolean(env.WORKOS_API_KEY && env.WORKOS_CLIENT_ID && env.WORKOS_COOKIE_PASSWORD);
}

export function createWorkOSClient(env: WorkOSEnv): WorkOSClient {
  return new WorkOS(env.WORKOS_API_KEY, { clientId: env.WORKOS_CLIENT_ID });
}
