import { AuthenticationException, type AuthenticationResponse, type User } from "@workos-inc/node";
import type { MeshDb } from "@agent-mesh/db";
import type { Env } from "../env.js";
import {
  clearCookie,
  DEV_SESSION_COOKIE,
  readCookie,
  seal,
  serializeCookie,
  SESSION_COOKIE,
  unseal,
} from "./cookies.js";
import { createWorkOSClient, isWorkOSConfigured, type WorkOSClient } from "./workos.js";
import { displayName, earliestWorkOSOrg, isOnboarded, orgIdForWorkOS, upsertUserMirror, workspaceForSession } from "./workspace.js";

/** The caller's session as the API sees it. `organizationId` is our org id (not WorkOS's). */
export interface SessionContext {
  userId: string;
  organizationId: string | null;
  user: { id: string; email: string; name: string };
  /** WorkOS session id; absent for development sessions. */
  sessionId?: string;
  /** Set-Cookie value when the session was refreshed and must be re-set. */
  setCookie?: string;
}

const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // the cookie outlives the access token; WorkOS session settings decide expiry
const DEV_PURPOSE = "dev-session";

export const isDevelopment = (env: Pick<Env, "ENVIRONMENT">) => env.ENVIRONMENT === "development";

/** Development sessions are sealed with WORKOS_COOKIE_PASSWORD, or a fixed key when it is unset. */
const devPassword = (env: Pick<Env, "WORKOS_COOKIE_PASSWORD">) =>
  env.WORKOS_COOKIE_PASSWORD || "agent-mesh-development-only-session-key";

export async function devSessionCookie(
  env: Env,
  request: Request,
  session: { userId: string; organizationId: string | null; email: string; name: string },
): Promise<string> {
  return serializeCookie(request, DEV_SESSION_COOKIE, await seal(devPassword(env), DEV_PURPOSE, session, SESSION_MAX_AGE), SESSION_MAX_AGE);
}

/**
 * Loads the caller's session from the WorkOS sealed-session cookie, refreshing it when the access
 * token has expired (the caller must re-set `setCookie`). In development (ENVIRONMENT exactly
 * "development") a development session cookie is accepted too.
 */
export async function loadSession(env: Env, db: MeshDb, request: Request): Promise<SessionContext | null> {
  if (isDevelopment(env)) {
    const dev = await unseal<{ userId: string; organizationId: string | null; email: string; name: string }>(
      devPassword(env),
      DEV_PURPOSE,
      readCookie(request, DEV_SESSION_COOKIE),
    );
    if (dev) {
      return { userId: dev.userId, organizationId: dev.organizationId, user: { id: dev.userId, email: dev.email, name: dev.name } };
    }
  }
  const sealed = readCookie(request, SESSION_COOKIE);
  if (!sealed || !isWorkOSConfigured(env)) return null;
  const workos = createWorkOSClient(env);
  const session = workos.userManagement.loadSealedSession({ sessionData: sealed, cookiePassword: env.WORKOS_COOKIE_PASSWORD! });
  let result = await session.authenticate();
  let setCookie: string | undefined;
  if (!result.authenticated && result.reason === "invalid_jwt") {
    const refreshed = await session.refresh();
    if (!refreshed.authenticated || !refreshed.sealedSession) return null;
    setCookie = serializeCookie(request, SESSION_COOKIE, refreshed.sealedSession, SESSION_MAX_AGE);
    result = { ...refreshed, accessToken: "" };
  }
  if (!result.authenticated) return null;
  return {
    userId: result.user.id,
    organizationId: result.organizationId ? await orgIdForWorkOS(db, result.organizationId) : null,
    user: { id: result.user.id, email: result.user.email, name: displayName(result.user) },
    sessionId: result.sessionId,
    setCookie,
  };
}

export const sealOptions = (env: Env) => ({ sealSession: true, cookiePassword: env.WORKOS_COOKIE_PASSWORD! });

/**
 * Runs a WorkOS authenticate call; when the user belongs to several organizations WorkOS asks for
 * one, and we pick the user's earliest mirrored membership (else the first offered).
 */
export async function authenticateSelectingOrg(
  env: Env,
  db: MeshDb,
  workos: WorkOSClient,
  run: () => Promise<AuthenticationResponse>,
): Promise<AuthenticationResponse> {
  try {
    return await run();
  } catch (err) {
    if (!(err instanceof AuthenticationException) || err.code !== "organization_selection_required" || !err.pendingAuthenticationToken) {
      throw err;
    }
    const offered = err.rawData.organizations ?? [];
    const userId = err.rawData.user?.id;
    const preferred = userId ? await earliestWorkOSOrg(db, userId) : null;
    const organizationId = offered.find((o) => o.id === preferred)?.id ?? offered[0]?.id;
    if (!organizationId) throw err;
    return workos.userManagement.authenticateWithOrganizationSelection({
      clientId: env.WORKOS_CLIENT_ID,
      pendingAuthenticationToken: err.pendingAuthenticationToken,
      organizationId,
      session: sealOptions(env),
    });
  }
}

/**
 * Finishes a successful WorkOS authentication: mirrors the user, scopes the session to their
 * workspace (creating the personal workspace on the first verified session), and returns the
 * `signed_in` body plus the session cookie.
 */
export async function completeSignIn(
  env: Env,
  db: MeshDb,
  workos: WorkOSClient,
  request: Request,
  auth: AuthenticationResponse,
  opts: { ignoreOrganization?: boolean } = {},
): Promise<{ body: SignedInBody; setCookie: string }> {
  await upsertUserMirror(db, auth.user);
  let sealed = auth.sealedSession;
  let workosOrgId = opts.ignoreOrganization ? undefined : auth.organizationId;
  if (!workosOrgId) {
    const target = await workspaceForSession(db, workos, auth.user.id);
    if (target) {
      const scoped = await workos.userManagement.authenticateWithRefreshToken({
        clientId: env.WORKOS_CLIENT_ID,
        refreshToken: auth.refreshToken,
        organizationId: target,
        session: sealOptions(env),
      });
      sealed = scoped.sealedSession;
      workosOrgId = target;
    }
  }
  if (!sealed) throw new Error("WorkOS did not return a sealed session");
  const organizationId = workosOrgId ? await orgIdForWorkOS(db, workosOrgId) : null;
  return {
    body: signedInBody(auth.user, await isOnboarded(db, organizationId, auth.user.id)),
    setCookie: serializeCookie(request, SESSION_COOKIE, sealed, SESSION_MAX_AGE),
  };
}

export type SignedInBody = {
  status: "signed_in";
  user: { id: string; email: string; name: string };
  onboarded: boolean;
};

export function signedInBody(user: Pick<User, "id" | "email" | "name" | "firstName" | "lastName">, onboarded: boolean): SignedInBody {
  return { status: "signed_in", user: { id: user.id, email: user.email, name: displayName(user) }, onboarded };
}

export const clearSessionCookies = (request: Request) => [
  clearCookie(request, SESSION_COOKIE),
  clearCookie(request, DEV_SESSION_COOKIE),
];
