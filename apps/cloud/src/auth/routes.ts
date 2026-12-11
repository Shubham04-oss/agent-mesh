import { Hono, type Context } from "hono";
import { z } from "zod";
import { AuthenticationException, type AuthenticationResponse, type User } from "@workos-inc/node";
import { and, asc, eq } from "drizzle-orm";
import { schema, type MeshDb } from "@agent-mesh/db";
import { emailLimiterKey, ipRateLimitKey, type LimitDecision } from "../auth-limits.js";
import { withDb } from "../db.js";
import type { Env } from "../env.js";
import { clearCookie, OAUTH_COOKIE, PENDING_COOKIE, readCookie, seal, serializeCookie, SESSION_COOKIE, unseal } from "./cookies.js";
import { AuthError, authErrorResponse, isEmailTaken, mapWorkOSError, rateLimited, weakPasswordFrom } from "./errors.js";
import {
  authenticateSelectingOrg,
  clearSessionCookies,
  completeSignIn,
  devSessionCookie,
  isDevelopment,
  loadSession,
  sealOptions,
  signedInBody,
} from "./session.js";
import { createWorkOSClient, isWorkOSConfigured, type WorkOSClient } from "./workos.js";
import { revokePreVerificationAccess, upsertUserMirror } from "./workspace.js";

/**
 * Headless auth on WorkOS User Management (our own pages; no hosted AuthKit UI). See the PR for
 * the API agreement with the web app. Responses never reveal whether an email has an account.
 */
type AuthEnv = { Bindings: Env };
export const authRoutes = new Hono<AuthEnv>();

const PENDING_PURPOSE = "pending-auth";
const OAUTH_PURPOSE = "oauth-state";
const PENDING_TTL = 10 * 60; // WorkOS codes expire after 10 minutes
const PENDING_PAD = 1536; // same sealed size whether or not a pending token is stored

type Pending = { email: string; kind: "verification" | "magic"; token: string };

const Email = z.string().trim().toLowerCase().pipe(z.email());
const SignUpBody = z.object({ email: Email, password: z.string().min(1), name: z.string().trim().max(200).optional() });
const PasswordBody = z.object({ email: Email, password: z.string().min(1) });
const EmailBody = z.object({ email: Email });
const CodeBody = z.object({ email: Email, code: z.string().trim().min(1).max(32) });
const ResetBody = z.object({ token: z.string().min(1), password: z.string().min(1) });

async function parse<T>(c: Context<AuthEnv>, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (parsed.success) return parsed.data;
  const field = parsed.error.issues[0]?.path[0];
  if (field === "email") throw new AuthError(400, "invalid_email", "Enter a valid email address.", "email");
  throw new AuthError(400, "invalid_credentials", "Missing or invalid fields.", typeof field === "string" ? field : undefined);
}

/** Per-IP limit (Cloudflare rate-limit binding, per location; IPv6 by /64). */
async function limitIp(c: Context<AuthEnv>, action: string): Promise<void> {
  const ip = ipRateLimitKey(c.req.header("cf-connecting-ip") ?? "unknown");
  const { success } = await c.env.AUTH_RATE_LIMITER.limit({ key: `auth-${action}:ip:${ip}` });
  if (!success) throw rateLimited(60_000);
}

/** Per-email limits (AuthLimiterDO): sends and failed verifications, global across locations. */
async function emailLimiter(c: Context<AuthEnv>, email: string) {
  return c.env.AUTH_LIMITER.get(c.env.AUTH_LIMITER.idFromName(await emailLimiterKey(email)));
}
const allowOrThrow = (d: LimitDecision) => {
  if (!d.allowed) throw rateLimited(d.retryAfterMs);
};

function requireWorkOS(env: Env): WorkOSClient {
  if (!isWorkOSConfigured(env)) throw new AuthError(503, "not_configured", "Sign-in is not configured.");
  return createWorkOSClient(env);
}

async function handle(c: Context<AuthEnv>, fn: (db: MeshDb) => Promise<Response>): Promise<Response> {
  try {
    return await withDb(c.env, fn);
  } catch (err) {
    if (err instanceof AuthError) return authErrorResponse(err);
    console.error("auth error", err);
    return authErrorResponse(new AuthError(500, "server_error", "Authentication is unavailable. Try again."));
  }
}

function json(body: unknown, cookies: string[] = [], status = 200): Response {
  const headers = new Headers({ "content-type": "application/json" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

async function pendingCookie(c: Context<AuthEnv>, pending: Pending): Promise<string> {
  const value = await seal(c.env.WORKOS_COOKIE_PASSWORD!, PENDING_PURPOSE, pending, PENDING_TTL, PENDING_PAD);
  return serializeCookie(c.req.raw, PENDING_COOKIE, value, PENDING_TTL);
}

const verifyEmailBody = (email: string) => ({ status: "verify_email" as const, email });

async function findUser(workos: WorkOSClient, email: string): Promise<User | null> {
  const list = await workos.userManagement.listUsers({ email });
  return list.data[0] ?? null;
}

/** Sends a Magic Auth code; failures other than rate limits are hidden (no account enumeration). */
async function sendMagicCode(workos: WorkOSClient, email: string): Promise<void> {
  try {
    await workos.userManagement.createMagicAuth({ email });
  } catch (err) {
    const mapped = mapWorkOSError(err, "code");
    if (mapped.code === "rate_limited") throw mapped;
    console.error("magic auth send failed", err);
  }
}

const sessionIdOf = (accessToken: string): string | undefined => {
  try {
    const payload = JSON.parse(atob(accessToken.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof payload.sid === "string" ? payload.sid : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Signs in with a Magic Auth code. When the account had never proven its email (for example an
 * attacker pre-registered it with a password), the code is the first proof: the old password is
 * replaced with a random one, its other sessions are revoked, and everything granted before the
 * proof is removed.
 */
async function signInWithMagicCode(c: Context<AuthEnv>, db: MeshDb, workos: WorkOSClient, email: string, code: string) {
  const before = await findUser(workos, email);
  const unproven = before !== null && !before.emailVerified;
  const auth = await authenticateSelectingOrg(c.env, db, workos, () =>
    workos.userManagement.authenticateWithMagicAuth({ clientId: c.env.WORKOS_CLIENT_ID, email, code, session: sealOptions(c.env) }),
  );
  if (unproven) {
    await workos.userManagement.updateUser({ userId: auth.user.id, password: randomPassword() });
    const keep = sessionIdOf(auth.accessToken);
    const sessions = await workos.userManagement.listSessions(auth.user.id);
    for (const s of sessions.data) if (s.id !== keep) await workos.userManagement.revokeSession({ sessionId: s.id });
    await revokePreVerificationAccess(db, workos, auth.user.id);
  }
  return completeSignIn(c.env, db, workos, c.req.raw, auth, { ignoreOrganization: unproven });
}

function randomPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(48));
  return `Rv1!${btoa(String.fromCharCode(...bytes))}`;
}

/** Runs a code check and records the outcome in the per-email failure counter. */
async function verifyCode<T>(c: Context<AuthEnv>, email: string, run: () => Promise<T>): Promise<T> {
  const limiter = await emailLimiter(c, email);
  allowOrThrow(await limiter.checkVerify());
  try {
    const result = await run();
    await limiter.recordVerify(true);
    return result;
  } catch (err) {
    const mapped = mapWorkOSError(err, "code");
    if (mapped.status === 401) await limiter.recordVerify(false);
    throw mapped;
  }
}

// 1. Sign up: always "verify_email". New email: create the user; WorkOS emails a verification
//    code and we keep the pending token in a sealed cookie. Existing email: send a Magic Auth code.
authRoutes.post("/sign-up", (c) =>
  handle(c, async (db) => {
    const workos = requireWorkOS(c.env);
    const { email, password, name } = await parse(c, SignUpBody);
    await limitIp(c, "send");
    allowOrThrow(await (await emailLimiter(c, email)).trySend());

    let created = false;
    if (!(await findUser(workos, email))) {
      try {
        await workos.userManagement.createUser({ email, password, name, emailVerified: false });
        created = true;
      } catch (err) {
        const weak = weakPasswordFrom(err);
        if (weak) throw weak;
        if (!isEmailTaken(err)) throw mapWorkOSError(err, "password");
      }
    }

    let pending: Pending = { email, kind: "magic", token: "" };
    if (created) {
      try {
        const auth = await workos.userManagement.authenticateWithPassword({ clientId: c.env.WORKOS_CLIENT_ID, email, password });
        // Email verification is off in the WorkOS environment: don't keep a session for an
        // unproven email; fall back to a Magic Auth code.
        const sid = sessionIdOf(auth.accessToken);
        if (sid) await workos.userManagement.revokeSession({ sessionId: sid });
        await sendMagicCode(workos, email);
      } catch (err) {
        if (!(err instanceof AuthenticationException) || err.code !== "email_verification_required" || !err.pendingAuthenticationToken) {
          throw mapWorkOSError(err, "password");
        }
        pending = { email, kind: "verification", token: err.pendingAuthenticationToken };
      }
    } else {
      await sendMagicCode(workos, email);
    }
    return json(verifyEmailBody(email), [await pendingCookie(c, pending)]);
  }),
);

// 2. Verify a sign-up: the server picks the grant from its own pending state.
authRoutes.post("/verify", (c) =>
  handle(c, async (db) => {
    const workos = requireWorkOS(c.env);
    const { email, code } = await parse(c, CodeBody);
    await limitIp(c, "verify");
    const pending = await unseal<Pending>(c.env.WORKOS_COOKIE_PASSWORD!, PENDING_PURPOSE, readCookie(c.req.raw, PENDING_COOKIE));
    const result = await verifyCode(c, email, async () => {
      if (pending?.email === email && pending.kind === "verification" && pending.token) {
        const auth = await authenticateSelectingOrg(c.env, db, workos, () =>
          workos.userManagement.authenticateWithEmailVerification({
            clientId: c.env.WORKOS_CLIENT_ID,
            code,
            pendingAuthenticationToken: pending.token,
            session: sealOptions(c.env),
          }),
        );
        return completeSignIn(c.env, db, workos, c.req.raw, auth);
      }
      return signInWithMagicCode(c, db, workos, email, code);
    });
    return json(result.body, [result.setCookie, clearCookie(c.req.raw, PENDING_COOKIE)]);
  }),
);

// 11. Resend the sign-up code. The server decides what to resend from its pending cookie: a new
//     email-verification code for a pending verification, otherwise a fresh Magic Auth code (which
//     /verify accepts). Same answer in every case; counts against the per-email send cap.
authRoutes.post("/verify/resend", (c) =>
  handle(c, async () => {
    const workos = requireWorkOS(c.env);
    const { email } = await parse(c, EmailBody);
    await limitIp(c, "send");
    allowOrThrow(await (await emailLimiter(c, email)).trySend());
    const pending = await unseal<Pending>(c.env.WORKOS_COOKIE_PASSWORD!, PENDING_PURPOSE, readCookie(c.req.raw, PENDING_COOKIE));
    let next: Pending = { email, kind: "magic", token: "" };
    if (pending?.email === email && pending.kind === "verification" && pending.token) {
      const user = await findUser(workos, email);
      if (user && !user.emailVerified) {
        try {
          await workos.userManagement.sendVerificationEmail({ userId: user.id });
          next = pending;
        } catch (err) {
          const mapped = mapWorkOSError(err, "code");
          if (mapped.code === "rate_limited") throw mapped;
          console.error("verification resend failed", err);
        }
      }
    }
    if (next.kind === "magic") await sendMagicCode(workos, email);
    return json(verifyEmailBody(email), [await pendingCookie(c, next)]);
  }),
);

// 3. Password sign-in. Unverified accounts get a verification code ("verify_email").
authRoutes.post("/sign-in/password", (c) =>
  handle(c, async (db) => {
    const workos = requireWorkOS(c.env);
    const { email, password } = await parse(c, PasswordBody);
    await limitIp(c, "verify");
    const limiter = await emailLimiter(c, email);
    allowOrThrow(await limiter.checkVerify());
    let auth: AuthenticationResponse;
    try {
      auth = await authenticateSelectingOrg(c.env, db, workos, () =>
        workos.userManagement.authenticateWithPassword({ clientId: c.env.WORKOS_CLIENT_ID, email, password, session: sealOptions(c.env) }),
      );
    } catch (err) {
      if (err instanceof AuthenticationException && err.code === "email_verification_required" && err.pendingAuthenticationToken) {
        await limiter.trySend(); // WorkOS just emailed a code
        return json(verifyEmailBody(email), [await pendingCookie(c, { email, kind: "verification", token: err.pendingAuthenticationToken })]);
      }
      const mapped = mapWorkOSError(err, "password");
      if (mapped.status === 401) await limiter.recordVerify(false);
      throw mapped;
    }
    await limiter.recordVerify(true);
    const result = await completeSignIn(c.env, db, workos, c.req.raw, auth);
    return json(result.body, [result.setCookie]);
  }),
);

// 4. Send a sign-in code (Magic Auth). Always "code_sent".
authRoutes.post("/code/send", (c) =>
  handle(c, async () => {
    const workos = requireWorkOS(c.env);
    const { email } = await parse(c, EmailBody);
    await limitIp(c, "send");
    allowOrThrow(await (await emailLimiter(c, email)).trySend());
    await sendMagicCode(workos, email);
    return json({ status: "code_sent" });
  }),
);

// 5. Sign in with a code. A new email gets an account here: the code proves ownership.
authRoutes.post("/code/verify", (c) =>
  handle(c, async (db) => {
    const workos = requireWorkOS(c.env);
    const { email, code } = await parse(c, CodeBody);
    await limitIp(c, "verify");
    const result = await verifyCode(c, email, () => signInWithMagicCode(c, db, workos, email, code));
    return json(result.body, [result.setCookie, clearCookie(c.req.raw, PENDING_COOKIE)]);
  }),
);

/** A same-origin path to return to after Google sign-in; anything else becomes "/". */
export function safeReturnPath(value: string | undefined | null): string {
  if (!value || value.length > 512) return "/";
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  if (/[\u0000-\u001f\u007f]/.test(value)) return "/";
  return value;
}

const webOrigin = (env: Env) => (env.WEB_ORIGIN ?? "").split(",").map((o) => o.trim()).filter(Boolean)[0] ?? "";
const callbackUrl = (c: Context<AuthEnv>) => `${new URL(c.req.url).origin}/api/auth/callback`;

// 6. Google: redirect to WorkOS, then back to the web app.
authRoutes.get("/google", async (c) => {
  if (!isWorkOSConfigured(c.env)) return authErrorResponse(new AuthError(503, "not_configured", "Sign-in is not configured."));
  const workos = createWorkOSClient(c.env);
  const state = crypto.randomUUID();
  const url = workos.userManagement.getAuthorizationUrl({
    provider: "GoogleOAuth",
    clientId: c.env.WORKOS_CLIENT_ID,
    redirectUri: callbackUrl(c),
    state,
  });
  const cookie = await seal(c.env.WORKOS_COOKIE_PASSWORD!, OAUTH_PURPOSE, { state, returnTo: safeReturnPath(c.req.query("return")) }, 600);
  return new Response(null, {
    status: 302,
    headers: { location: url, "set-cookie": serializeCookie(c.req.raw, OAUTH_COOKIE, cookie, 600) },
  });
});

authRoutes.get("/callback", async (c) => {
  const fail = () =>
    new Response(null, {
      status: 302,
      headers: { location: `${webOrigin(c.env)}/sign-in?error=google_failed`, "set-cookie": clearCookie(c.req.raw, OAUTH_COOKIE) },
    });
  if (!isWorkOSConfigured(c.env)) return fail();
  const saved = await unseal<{ state: string; returnTo: string }>(c.env.WORKOS_COOKIE_PASSWORD!, OAUTH_PURPOSE, readCookie(c.req.raw, OAUTH_COOKIE));
  const code = c.req.query("code");
  if (!saved || !code || c.req.query("state") !== saved.state) return fail();
  try {
    return await withDb(c.env, async (db) => {
      const workos = createWorkOSClient(c.env);
      const auth = await authenticateSelectingOrg(c.env, db, workos, () =>
        workos.userManagement.authenticateWithCode({ clientId: c.env.WORKOS_CLIENT_ID, code, session: sealOptions(c.env) }),
      );
      const result = await completeSignIn(c.env, db, workos, c.req.raw, auth);
      const headers = new Headers({ location: `${webOrigin(c.env)}${safeReturnPath(saved.returnTo)}` });
      headers.append("set-cookie", result.setCookie);
      headers.append("set-cookie", clearCookie(c.req.raw, OAUTH_COOKIE));
      return new Response(null, { status: 302, headers });
    });
  } catch (err) {
    console.error("google sign-in failed", err);
    return fail();
  }
});

// 7. Forgot password: always "sent". WorkOS emails the reset link (dashboard: password reset URL).
authRoutes.post("/password/forgot", (c) =>
  handle(c, async () => {
    const workos = requireWorkOS(c.env);
    const { email } = await parse(c, EmailBody);
    await limitIp(c, "send");
    allowOrThrow(await (await emailLimiter(c, email)).trySend());
    try {
      await workos.userManagement.createPasswordReset({ email });
    } catch (err) {
      const mapped = mapWorkOSError(err, "code");
      if (mapped.code === "rate_limited") throw mapped;
    }
    return json({ status: "sent" });
  }),
);

// 8. Reset password with the emailed token, then sign in.
authRoutes.post("/password/reset", (c) =>
  handle(c, async (db) => {
    const workos = requireWorkOS(c.env);
    const { token, password } = await parse(c, ResetBody);
    await limitIp(c, "verify");
    let user: User;
    try {
      ({ user } = await workos.userManagement.resetPassword({ token, newPassword: password }));
    } catch (err) {
      throw weakPasswordFrom(err) ?? mapWorkOSError(err, "code");
    }
    try {
      const auth = await authenticateSelectingOrg(c.env, db, workos, () =>
        workos.userManagement.authenticateWithPassword({ clientId: c.env.WORKOS_CLIENT_ID, email: user.email, password, session: sealOptions(c.env) }),
      );
      const result = await completeSignIn(c.env, db, workos, c.req.raw, auth);
      return json(result.body, [result.setCookie]);
    } catch (err) {
      if (err instanceof AuthenticationException && err.code === "email_verification_required" && err.pendingAuthenticationToken) {
        return json(verifyEmailBody(user.email), [
          await pendingCookie(c, { email: user.email, kind: "verification", token: err.pendingAuthenticationToken }),
        ]);
      }
      throw mapWorkOSError(err, "password");
    }
  }),
);

// 9. Sign out: revoke the WorkOS session and clear the cookies.
authRoutes.post("/sign-out", (c) =>
  handle(c, async (db) => {
    const session = await loadSession(c.env, db, c.req.raw).catch(() => null);
    if (session?.sessionId && isWorkOSConfigured(c.env)) {
      await createWorkOSClient(c.env).userManagement.revokeSession({ sessionId: session.sessionId }).catch(() => {});
    }
    return json({ status: "signed_out" }, clearSessionCookies(c.req.raw));
  }),
);

// 10. The current session.
authRoutes.get("/session", (c) =>
  handle(c, async (db) => {
    const session = await loadSession(c.env, db, c.req.raw);
    if (!session) return json({ error: { code: "invalid_credentials", message: "Not signed in." } }, [], 401);
    return json({ user: session.user, organizationId: session.organizationId }, session.setCookie ? [session.setCookie] : []);
  }),
);

// Switch the active organization (an addition to the agreed API; the web app and the e2e script use
// it). The caller must be a member (Postgres mirror). WorkOS sessions are re-scoped by refreshing
// with the WorkOS organization id; development sessions just re-seal their cookie.
authRoutes.post("/organization/set-active", (c) =>
  handle(c, async (db) => {
    const { organizationId } = await parse(c, z.object({ organizationId: z.string().min(1) }));
    const session = await loadSession(c.env, db, c.req.raw);
    if (!session) return json({ error: { code: "invalid_credentials", message: "Not signed in." } }, [], 401);
    const [membership] = await db
      .select({ workosId: schema.organization.workosOrganizationId })
      .from(schema.member)
      .innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
      .where(and(eq(schema.member.userId, session.userId), eq(schema.member.organizationId, organizationId)))
      .limit(1);
    if (!membership) return json({ error: { code: "invalid_credentials", message: "Not a member of that organization." } }, [], 403);
    if (!session.sessionId) {
      return json({ status: "ok", organizationId }, [
        await devSessionCookie(c.env, c.req.raw, { userId: session.userId, organizationId, email: session.user.email, name: session.user.name }),
      ]);
    }
    if (!membership.workosId) throw new AuthError(400, "invalid_credentials", "That organization is not in WorkOS.");
    const sealed = readCookie(c.req.raw, SESSION_COOKIE)!;
    const refreshed = await createWorkOSClient(c.env)
      .userManagement.loadSealedSession({ sessionData: sealed, cookiePassword: c.env.WORKOS_COOKIE_PASSWORD! })
      .refresh({ organizationId: membership.workosId });
    if (!refreshed.authenticated || !refreshed.sealedSession) {
      return json({ error: { code: "invalid_credentials", message: "Not signed in." } }, [], 401);
    }
    return json({ status: "ok", organizationId }, [serializeCookie(c.req.raw, SESSION_COOKIE, refreshed.sealedSession, 60 * 60 * 24 * 30)]);
  }),
);

/**
 * Development only (ENVIRONMENT exactly "development"): sign in as any email without WorkOS, for
 * the web dev quick sign-in and scripts/e2e-playground.ts. The session lives in a sealed
 * development cookie that production never accepts.
 */
export const devAuthRoutes = new Hono<AuthEnv>();
devAuthRoutes.post("/sign-in", (c) =>
  handle(c, async (db) => {
    if (!isDevelopment(c.env)) return json({ error: { code: "not_configured", message: "Not found" } }, [], 404);
    const body = await parse(c, z.object({ email: Email, name: z.string().trim().max(200).optional() }));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.email));
    const userId = `dev_${[...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
    const user = { id: userId, email: body.email, emailVerified: true, name: body.name ?? null, firstName: null, lastName: null, profilePictureUrl: null };
    await upsertUserMirror(db, user);
    const organizationId = await devWorkspace(db, userId);
    const name = body.name ?? body.email.split("@")[0]!;
    return json(signedInBody(user, false), [
      await devSessionCookie(c.env, c.req.raw, { userId, organizationId, email: body.email, name }),
    ]);
  }),
);

/** Development workspace: earliest mirrored membership, else a local personal org (no WorkOS). */
async function devWorkspace(db: MeshDb, userId: string): Promise<string> {
  const [row] = await db
    .select({ organizationId: schema.member.organizationId })
    .from(schema.member)
    .where(eq(schema.member.userId, userId))
    .orderBy(asc(schema.member.createdAt))
    .limit(1);
  if (row) return row.organizationId;
  const organizationId = `org_personal_${userId}`;
  await db.insert(schema.organization).values({ id: organizationId, name: "Personal workspace", slug: `personal-${userId}` }).onConflictDoNothing();
  await db.insert(schema.member).values({ id: `mem_personal_${userId}`, organizationId, userId, role: "owner" }).onConflictDoNothing();
  return organizationId;
}
