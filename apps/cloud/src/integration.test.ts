import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import {
  AuthenticationException,
  ConflictException,
  GenericServerException,
  UnprocessableEntityException,
} from "@workos-inc/node";
import { createDb, schema, type MeshDb } from "@agent-mesh/db";
import { decideSend, decideVerify, emptyLimitState, recordVerify, type LimitState } from "./auth-limits.js";
import type { Env } from "./env.js";

/**
 * End-to-end auth tests: the real Worker app against real Postgres (committed migrations), with
 * an in-memory fake of the WorkOS SDK (no network). Runs when TEST_DATABASE_URL is set; CI
 * provides Postgres.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;
const WEB = "http://localhost:5173";

// ---- Fake WorkOS (users, codes, sessions, orgs, memberships) --------------------------------
const fake = vi.hoisted(() => ({
  seq: 0,
  users: new Map<string, { id: string; email: string; emailVerified: boolean; password?: string; name: string | null }>(),
  orgs: new Map<string, { id: string; name: string; externalId: string | null }>(),
  idem: new Map<string, string>(),
  memberships: new Map<string, { id: string; organizationId: string; userId: string }>(),
  sessions: new Map<string, { userId: string; orgId?: string; revoked: boolean; expired: boolean }>(),
  pending: new Map<string, { userId: string; code: string }>(),
  magic: new Map<string, string>(),
  resets: new Map<string, string>(),
  oauthCodes: new Map<string, string>(),
  outbox: [] as { to: string; kind: "verification" | "magic" | "reset"; code: string }[],
}));

function fakeUserJson(u: { id: string; email: string; emailVerified: boolean; name: string | null }) {
  return { object: "user" as const, id: u.id, email: u.email, emailVerified: u.emailVerified, name: u.name, firstName: null, lastName: null, profilePictureUrl: null, lastSignInAt: null, locale: null, createdAt: new Date(), updatedAt: new Date(), externalId: null, metadata: {} };
}

vi.mock("./auth/workos.js", () => {
  const id = (p: string) => `${p}_${++fake.seq}_${Math.random().toString(36).slice(2, 8)}`;
  const code6 = () => String(100000 + Math.floor(Math.random() * 900000));
  const userByEmail = (email: string) => [...fake.users.values()].find((u) => u.email === email.toLowerCase());
  const membershipsOf = (userId: string) => [...fake.memberships.values()].filter((m) => m.userId === userId);
  const bad = (message: string, code: string) => new GenericServerException(400, message, { code, message }, "req");

  function session(userId: string, orgId?: string) {
    const sid = id("session");
    fake.sessions.set(sid, { userId, orgId, revoked: false, expired: false });
    return {
      user: fakeUserJson(fake.users.get(userId)!),
      organizationId: orgId,
      accessToken: `h.${btoa(JSON.stringify({ sid }))}.s`,
      refreshToken: `rt:${sid}`,
      sealedSession: `sealed:${sid}`,
    };
  }
  /** Like WorkOS: scope to the single membership, ask for a selection when there are several. */
  function authenticateUser(userId: string) {
    const ms = membershipsOf(userId);
    if (ms.length > 1) {
      throw new AuthenticationException(403, {
        code: "organization_selection_required",
        message: "select",
        pending_authentication_token: id("pending"),
        organizations: ms.map((m) => ({ id: m.organizationId, name: fake.orgs.get(m.organizationId)?.name ?? "" })),
        user: { id: userId } as never,
      }, "req");
    }
    return session(userId, ms[0]?.organizationId);
  }
  function requireVerified(u: { id: string; email: string; emailVerified: boolean }) {
    if (u.emailVerified) return;
    const token = id("pending");
    const code = code6();
    fake.pending.set(token, { userId: u.id, code });
    fake.outbox.push({ to: u.email, kind: "verification", code });
    throw new AuthenticationException(403, { code: "email_verification_required", message: "verify", pending_authentication_token: token }, "req");
  }
  function loadSealed(sessionData: string) {
    const sid = sessionData.replace(/^sealed:/, "");
    return {
      async authenticate() {
        const s = fake.sessions.get(sid);
        if (!s || s.revoked) return { authenticated: false as const, reason: "invalid_session_cookie" };
        if (s.expired) return { authenticated: false as const, reason: "invalid_jwt" };
        return { authenticated: true as const, sessionId: sid, organizationId: s.orgId, user: fakeUserJson(fake.users.get(s.userId)!), accessToken: "a", authenticationMethod: "Password" };
      },
      async refresh(opts: { organizationId?: string } = {}) {
        const s = fake.sessions.get(sid);
        if (!s || s.revoked) return { authenticated: false as const, reason: "invalid_grant" };
        const orgId = opts.organizationId ?? s.orgId;
        if (orgId && !membershipsOf(s.userId).some((m) => m.organizationId === orgId)) return { authenticated: false as const, reason: "invalid_grant" };
        s.revoked = true;
        const next = session(s.userId, orgId);
        return { authenticated: true as const, sealedSession: next.sealedSession, sessionId: next.sealedSession.replace("sealed:", ""), organizationId: orgId, user: next.user, authenticationMethod: "Password" };
      },
    };
  }

  const client = {
    userManagement: {
      async listUsers({ email }: { email: string }) {
        const u = userByEmail(email);
        return { data: u ? [fakeUserJson(u)] : [] };
      },
      async getUser(userId: string) {
        return fakeUserJson(fake.users.get(userId)!);
      },
      async createUser({ email, password, name }: { email: string; password?: string; name?: string }) {
        if (userByEmail(email)) throw new ConflictException({ message: "Email already exists", requestID: "req" });
        if (password && password.length < 10) {
          throw new UnprocessableEntityException({ code: "password_strength_error", message: "Password must be at least 10 characters.", requestID: "req" });
        }
        const u = { id: id("user"), email: email.toLowerCase(), emailVerified: false, password, name: name ?? null };
        fake.users.set(u.id, u);
        return fakeUserJson(u);
      },
      async updateUser({ userId, password }: { userId: string; password?: string }) {
        const u = fake.users.get(userId)!;
        if (password) u.password = password;
        return fakeUserJson(u);
      },
      async authenticateWithPassword({ email, password }: { email: string; password: string }) {
        const u = userByEmail(email);
        if (!u || !u.password || u.password !== password) throw bad("Invalid credentials.", "invalid_credentials");
        requireVerified(u);
        return authenticateUser(u.id);
      },
      async authenticateWithEmailVerification({ code, pendingAuthenticationToken }: { code: string; pendingAuthenticationToken: string }) {
        const p = fake.pending.get(pendingAuthenticationToken);
        if (!p || p.code !== code) throw bad("Invalid one-time code.", "invalid_one_time_code");
        fake.pending.delete(pendingAuthenticationToken);
        fake.users.get(p.userId)!.emailVerified = true;
        return authenticateUser(p.userId);
      },
      async sendVerificationEmail({ userId }: { userId: string }) {
        const u = fake.users.get(userId)!;
        const code = code6();
        for (const p of fake.pending.values()) if (p.userId === userId) p.code = code; // a new code replaces the old one
        fake.outbox.push({ to: u.email, kind: "verification", code });
        return { user: fakeUserJson(u) };
      },
      async createMagicAuth({ email }: { email: string }) {
        const code = code6();
        fake.magic.set(email.toLowerCase(), code);
        fake.outbox.push({ to: email.toLowerCase(), kind: "magic", code });
        return { id: id("magic"), email, code };
      },
      async authenticateWithMagicAuth({ email, code }: { email: string; code: string }) {
        if (fake.magic.get(email.toLowerCase()) !== code) throw bad("Invalid one-time code.", "invalid_one_time_code");
        fake.magic.delete(email.toLowerCase());
        let u = userByEmail(email);
        if (!u) {
          u = { id: id("user"), email: email.toLowerCase(), emailVerified: true, name: null };
          fake.users.set(u.id, u);
        }
        u.emailVerified = true; // a Magic Auth code proves the mailbox; any old password stays (as in WorkOS)
        return authenticateUser(u.id);
      },
      async authenticateWithOrganizationSelection({ organizationId }: { organizationId: string }) {
        const m = [...fake.memberships.values()].find((x) => x.organizationId === organizationId)!;
        return session(m.userId, organizationId);
      },
      async authenticateWithRefreshToken({ refreshToken, organizationId }: { refreshToken: string; organizationId?: string }) {
        const s = fake.sessions.get(refreshToken.replace("rt:", ""))!;
        if (organizationId && !membershipsOf(s.userId).some((m) => m.organizationId === organizationId)) throw bad("Not a member", "invalid_grant");
        s.revoked = true;
        return session(s.userId, organizationId);
      },
      async authenticateWithCode({ code }: { code: string }) {
        const email = fake.oauthCodes.get(code);
        if (!email) throw bad("Invalid code", "invalid_grant");
        let u = userByEmail(email);
        if (!u) {
          u = { id: id("user"), email, emailVerified: true, name: "Google User" };
          fake.users.set(u.id, u);
        }
        return authenticateUser(u.id);
      },
      getAuthorizationUrl({ redirectUri, state, provider }: { redirectUri: string; state: string; provider: string }) {
        return `https://auth.workos.test/authorize?provider=${provider}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`;
      },
      async createPasswordReset({ email }: { email: string }) {
        if (!userByEmail(email)) throw new GenericServerException(404, "Not found", {}, "req");
        const token = id("reset");
        fake.resets.set(token, email.toLowerCase());
        fake.outbox.push({ to: email.toLowerCase(), kind: "reset", code: token });
        return {};
      },
      async resetPassword({ token, newPassword }: { token: string; newPassword: string }) {
        const email = fake.resets.get(token);
        if (!email) throw bad("Invalid token", "password_reset_token_invalid");
        if (newPassword.length < 10) {
          throw new UnprocessableEntityException({ code: "password_strength_error", message: "Password must be at least 10 characters.", requestID: "req" });
        }
        const u = userByEmail(email)!;
        u.password = newPassword;
        u.emailVerified = true;
        return { user: fakeUserJson(u) };
      },
      async listSessions(userId: string) {
        return { data: [...fake.sessions].filter(([, s]) => s.userId === userId && !s.revoked).map(([sid]) => ({ id: sid })) };
      },
      async revokeSession({ sessionId }: { sessionId: string }) {
        const s = fake.sessions.get(sessionId);
        if (s) s.revoked = true;
      },
      loadSealedSession({ sessionData }: { sessionData: string }) {
        return loadSealed(sessionData);
      },
      async createOrganizationMembership({ organizationId, userId }: { organizationId: string; userId: string }) {
        const m = { id: id("om"), organizationId, userId };
        fake.memberships.set(m.id, m);
        return { ...m, status: "active", role: { slug: "member" } };
      },
      async listOrganizationMemberships({ userId }: { userId: string }) {
        return { data: membershipsOf(userId) };
      },
      async deleteOrganizationMembership(mid: string) {
        fake.memberships.delete(mid);
      },
    },
    organizations: {
      async createOrganization({ name, externalId }: { name: string; externalId?: string }, opts?: { idempotencyKey?: string }) {
        const existing = opts?.idempotencyKey ? fake.idem.get(opts.idempotencyKey) : undefined;
        if (existing && fake.orgs.has(existing)) return fake.orgs.get(existing)!;
        const org = { id: id("org"), name, externalId: externalId ?? null };
        fake.orgs.set(org.id, org);
        if (opts?.idempotencyKey) fake.idem.set(opts.idempotencyKey, org.id);
        return org;
      },
      async getOrganization(orgId: string) {
        return fake.orgs.get(orgId)!;
      },
      async deleteOrganization(orgId: string) {
        fake.orgs.delete(orgId);
        for (const [mid, m] of fake.memberships) if (m.organizationId === orgId) fake.memberships.delete(mid);
      },
    },
    webhooks: {
      async constructEvent({ payload, sigHeader, secret }: { payload: string; sigHeader: string; secret: string }) {
        if (sigHeader !== `valid:${secret}`) throw new Error("Signature mismatch");
        return JSON.parse(payload);
      },
    },
  };
  return {
    isWorkOSConfigured: (env: Env) => Boolean(env.WORKOS_API_KEY && env.WORKOS_CLIENT_ID && env.WORKOS_COOKIE_PASSWORD),
    createWorkOSClient: () => client,
  };
});

const { default: worker } = await import("./index.js");

// ---- Environment and client -----------------------------------------------------------------
function memoryLimiterNamespace() {
  const states = new Map<string, LimitState>();
  const get = (name: string) => states.get(name) ?? emptyLimitState();
  return {
    idFromName: (name: string) => name,
    get: (name: string) => ({
      async trySend() {
        const { state, ...d } = decideSend(get(name), Date.now());
        states.set(name, state);
        return d;
      },
      async checkVerify() {
        return decideVerify(get(name), Date.now());
      },
      async recordVerify(ok: boolean) {
        states.set(name, recordVerify(get(name), ok, Date.now()));
      },
    }),
  };
}

function testEnv(overrides: Partial<Env> = {}): Env {
  return {
    ENVIRONMENT: "production",
    DATABASE_URL,
    WEB_ORIGIN: WEB,
    CF_AI_GATEWAY_ID: "mandate",
    WORKOS_API_KEY: "sk_test_fake",
    WORKOS_CLIENT_ID: "client_fake",
    WORKOS_COOKIE_PASSWORD: "integration-test-cookie-password-0123456789",
    WORKOS_WEBHOOK_SECRET: "whsec_fake",
    AUTH_RATE_LIMITER: { limit: async () => ({ success: true }) },
    AUTH_LIMITER: memoryLimiterNamespace(),
    AGENT_ACTOR: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => Response.json({ ok: true, actor: "stub" }) }),
    },
    ...overrides,
  } as unknown as Env;
}

/** A browser-like client: keeps cookies and sends the web Origin. */
class Client {
  cookies = new Map<string, string>();
  constructor(private env: Env) {}

  async request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const h = new Headers({ origin: WEB, "cf-connecting-ip": "203.0.113.10", ...headers });
    if (body !== undefined) h.set("content-type", "application/json");
    if (this.cookies.size) h.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const res = await worker.fetch(
      new Request(`http://localhost:8787${path}`, {
        method,
        headers: h,
        body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
        redirect: "manual",
      }),
      this.env,
      { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
    );
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair!.indexOf("=");
      const name = pair!.slice(0, i).trim();
      if (/max-age=0/i.test(c)) this.cookies.delete(name);
      else this.cookies.set(name, pair!.slice(i + 1));
    }
    return res;
  }
  post = (path: string, body: unknown = {}) => this.request("POST", path, body);
  get = (path: string) => this.request("GET", path);
  get hasSession() {
    return this.cookies.has("agent-mesh.session");
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON bodies in tests
const jsonOf = async (res: Response): Promise<any> => res.json();
const lastCode = (email: string, kind: "verification" | "magic" | "reset") => {
  const m = [...fake.outbox].reverse().find((x) => x.to === email.toLowerCase() && x.kind === kind);
  if (!m) throw new Error(`no ${kind} code for ${email}`);
  return m.code;
};
let n = 0;
const RUN = Date.now().toString(36);
const freshEmail = (label: string) => `${label}-${Date.now()}-${n++}@example.test`;

describe.skipIf(!DATABASE_URL)("WorkOS auth against Postgres", () => {
  let db: MeshDb;
  let env: Env;

  beforeAll(async () => {
    db = createDb(DATABASE_URL!);
    await migrate(db, { migrationsFolder: fileURLToPath(new URL("../../../packages/db/drizzle", import.meta.url)) });
  });
  beforeEach(() => {
    env = testEnv();
  });
  afterAll(async () => {
    await db?.$client.end();
  });

  const userIdOf = (email: string) => [...fake.users.values()].find((u) => u.email === email.toLowerCase())!.id;
  const membersOf = (organizationId: string) => db.select().from(schema.member).where(eq(schema.member.organizationId, organizationId));

  async function signInWithCode(client: Client, email: string) {
    expect(await jsonOf(await client.post("/api/auth/code/send", { email }))).toEqual({ status: "code_sent" });
    const res = await client.post("/api/auth/code/verify", { email, code: lastCode(email, "magic") });
    expect(res.status).toBe(200);
    return jsonOf(res);
  }

  it("password sign-up: verify_email, then the emailed code signs in to a fresh personal workspace", async () => {
    const email = freshEmail("signup");
    const client = new Client(env);

    const signUp = await client.post("/api/auth/sign-up", { email, password: "Correct-horse-1", name: "New Person" });
    expect(signUp.status).toBe(200);
    expect(await jsonOf(signUp)).toEqual({ status: "verify_email", email });
    expect(client.hasSession).toBe(false);
    expect((await client.get("/api/auth/session")).status).toBe(401);

    const verify = await client.post("/api/auth/verify", { email, code: lastCode(email, "verification") });
    expect(verify.status).toBe(200);
    const userId = userIdOf(email);
    expect(await jsonOf(verify)).toEqual({ status: "signed_in", user: { id: userId, email, name: "New Person" }, onboarded: false });
    expect(client.hasSession).toBe(true);
    expect(client.cookies.has("agent-mesh.pending")).toBe(false);

    expect(await jsonOf(await client.get("/api/auth/session"))).toEqual({
      user: { id: userId, email, name: "New Person" },
      organizationId: `org_personal_${userId}`,
    });
    expect((await client.get("/api/me/agent")).status).toBe(200);
    expect((await membersOf(`org_personal_${userId}`)).map((m) => m.userId)).toEqual([userId]);

    // The password works afterwards; a wrong one is invalid_credentials.
    expect(await jsonOf(await new Client(env).post("/api/auth/sign-in/password", { email, password: "Correct-horse-1" }))).toMatchObject({ status: "signed_in" });
    const wrong = await new Client(env).post("/api/auth/sign-in/password", { email, password: "nope-nope-nope" });
    expect(wrong.status).toBe(401);
    expect((await jsonOf(wrong)).error.code).toBe("invalid_credentials");
  });

  it("resends the sign-up code from the server's pending state, the same answer in every case", async () => {
    // Pending email verification: a new verification code replaces the old one.
    const email = freshEmail("resend");
    const client = new Client(env);
    await client.post("/api/auth/sign-up", { email, password: "Correct-horse-1" });
    const first = lastCode(email, "verification");
    expect(await jsonOf(await client.post("/api/auth/verify/resend", { email }))).toEqual({ status: "verify_email", email });
    const second = lastCode(email, "verification");
    expect(second).not.toBe(first);
    const verificationCookieLength = client.cookies.get("agent-mesh.pending")!.length;
    expect((await client.post("/api/auth/verify", { email, code: first })).status).toBe(401);
    expect(await jsonOf(await client.post("/api/auth/verify", { email, code: second }))).toMatchObject({ status: "signed_in" });

    // No pending verification (another browser, or an existing account): a Magic Auth code,
    // which /verify accepts. Same response and cookie size.
    const elsewhere = new Client(env);
    const res = await elsewhere.post("/api/auth/verify/resend", { email });
    expect(await jsonOf(res)).toEqual({ status: "verify_email", email });
    expect(elsewhere.cookies.get("agent-mesh.pending")!.length).toBe(verificationCookieLength);
    expect(await jsonOf(await elsewhere.post("/api/auth/verify", { email, code: lastCode(email, "magic") }))).toMatchObject({ status: "signed_in" });

    // Counts against the per-email send cap (sign-up + resends): the 6th send is refused.
    const capped = freshEmail("resend-cap");
    const c2 = new Client(env);
    await c2.post("/api/auth/sign-up", { email: capped, password: "Correct-horse-1" });
    for (let i = 0; i < 4; i++) expect((await c2.post("/api/auth/verify/resend", { email: capped })).status).toBe(200);
    const blocked = await c2.post("/api/auth/verify/resend", { email: capped });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await jsonOf(blocked)).error.code).toBe("rate_limited");
  });

  it("sign-up answers the same for a new and an existing email", async () => {
    const existing = freshEmail("existing");
    await new Client(env).post("/api/auth/sign-up", { email: existing, password: "First-pass-123" });

    const shape = async (email: string) => {
      const client = new Client(env);
      const res = await client.post("/api/auth/sign-up", { email, password: "Other-pass-456" });
      const body = await jsonOf(res);
      return {
        status: res.status,
        body: { ...body, email: "" },
        cookies: [...client.cookies.keys()],
        pendingLength: client.cookies.get("agent-mesh.pending")?.length,
      };
    };
    expect(await shape(existing)).toEqual(await shape(freshEmail("brand-new")));

    // For the existing account a sign-in code went out, and /verify accepts it.
    const owner = new Client(env);
    await owner.post("/api/auth/sign-up", { email: existing, password: "whatever-123" });
    expect(await jsonOf(await owner.post("/api/auth/verify", { email: existing, code: lastCode(existing, "magic") }))).toMatchObject({ status: "signed_in" });
  });

  it("blocks the pre-hijack attack end to end", async () => {
    const victim = freshEmail("victim");
    const attacker = new Client(env);

    // 1. The attacker signs up with the victim's email and their own password: no session.
    expect(await jsonOf(await attacker.post("/api/auth/sign-up", { email: victim, password: "Attacker-pass-1" }))).toEqual({ status: "verify_email", email: victim });
    expect(attacker.hasSession).toBe(false);
    // The password only leads to another code, which goes to the victim's mailbox.
    expect(await jsonOf(await attacker.post("/api/auth/sign-in/password", { email: victim, password: "Attacker-pass-1" }))).toEqual({ status: "verify_email", email: victim });
    expect(attacker.hasSession).toBe(false);
    const victimId = userIdOf(victim);

    // Legacy grant from before verification: an accomplice inside the account's old workspace.
    const accomplice = freshEmail("accomplice");
    await signInWithCode(new Client(env), accomplice);
    const ourOrgId = `org_personal_${victimId}`;
    const wosOrg = { id: `org_legacy_${victimId}`, name: "Personal workspace", externalId: ourOrgId };
    fake.orgs.set(wosOrg.id, wosOrg);
    fake.memberships.set(`om_v_${victimId}`, { id: `om_v_${victimId}`, organizationId: wosOrg.id, userId: victimId });
    fake.memberships.set(`om_a_${victimId}`, { id: `om_a_${victimId}`, organizationId: wosOrg.id, userId: userIdOf(accomplice) });
    await db.insert(schema.user).values({ id: victimId, email: victim, name: "Victim", emailVerified: false }).onConflictDoNothing();
    await db.insert(schema.organization).values({ id: ourOrgId, name: "Personal workspace", workosOrganizationId: wosOrg.id });
    await db.insert(schema.member).values([
      { id: `om_v_${victimId}`, organizationId: ourOrgId, userId: victimId, role: "owner" },
      { id: `om_a_${victimId}`, organizationId: ourOrgId, userId: userIdOf(accomplice), role: "owner" },
    ]);

    // 2. The victim signs in by code: the first proof of the mailbox.
    const victimClient = new Client(env);
    expect(await signInWithCode(victimClient, victim)).toMatchObject({ status: "signed_in", user: { id: victimId } });

    // 3. The attacker's password no longer works, and the old grants are gone.
    const retry = await attacker.post("/api/auth/sign-in/password", { email: victim, password: "Attacker-pass-1" });
    expect(retry.status).toBe(401);
    expect((await jsonOf(retry)).error.code).toBe("invalid_credentials");
    expect(fake.orgs.has(wosOrg.id)).toBe(false);
    expect((await jsonOf(await victimClient.get("/api/auth/session"))).organizationId).toBe(ourOrgId);
    expect((await membersOf(ourOrgId)).map((m) => m.userId)).toEqual([victimId]);
    const wosMembers = [...fake.memberships.values()].filter((m) => fake.orgs.get(m.organizationId)?.externalId === ourOrgId);
    expect(wosMembers.map((m) => m.userId)).toEqual([victimId]);
  });

  it("does not re-grant a removed personal-workspace membership", async () => {
    const email = freshEmail("removed");
    await signInWithCode(new Client(env), email);
    const userId = userIdOf(email);
    const orgId = `org_personal_${userId}`;
    for (const [mid, m] of fake.memberships) if (m.userId === userId) fake.memberships.delete(mid);
    await db.delete(schema.member).where(eq(schema.member.organizationId, orgId));

    const client = new Client(env);
    await signInWithCode(client, email);
    expect((await jsonOf(await client.get("/api/auth/session"))).organizationId).toBeNull();
    expect((await client.get("/api/me/agent")).status).toBe(403);
    expect(await membersOf(orgId)).toEqual([]);
  });

  it("keeps a personal agent private to its owner, even within the same org", async () => {
    const owner = new Client(env);
    await signInWithCode(owner, freshEmail("owner"));
    const ownerAgent = (await jsonOf(await owner.get("/api/me/agent"))).agent as { id: string; organizationId: string };
    const [org] = await db.select().from(schema.organization).where(eq(schema.organization.id, ownerAgent.organizationId));

    const otherEmail = freshEmail("member");
    const other = new Client(env);
    await signInWithCode(other, otherEmail);
    const otherId = userIdOf(otherEmail);
    fake.memberships.set(`om_x_${otherId}`, { id: `om_x_${otherId}`, organizationId: org!.workosOrganizationId!, userId: otherId });
    await db.insert(schema.member).values({ id: `om_x_${otherId}`, organizationId: org!.id, userId: otherId, role: "member" });
    expect((await other.post("/api/auth/organization/set-active", { organizationId: org!.id })).status).toBe(200);
    expect((await jsonOf(await other.get("/api/auth/session"))).organizationId).toBe(org!.id);

    const base = `/api/agents/${ownerAgent.id}`;
    expect((await other.post(`${base}/chat`, { prompt: "hi" })).status).toBe(404);
    expect((await other.get(`${base}/status`)).status).toBe(404);
    expect((await other.post("/api/routines/trigger", { agentId: ownerAgent.id, prompt: "x", routineId: "r" })).status).toBe(404);
    expect((await owner.get(`${base}/status`)).status).toBe(200);

    // With two memberships, WorkOS asks to pick an organization: the earliest membership wins.
    const fresh = new Client(env);
    await signInWithCode(fresh, otherEmail);
    expect((await jsonOf(await fresh.get("/api/auth/session"))).organizationId).toBe(`org_personal_${otherId}`);
  });

  it("refreshes an expired session and re-sets the cookie", async () => {
    const client = new Client(env);
    await signInWithCode(client, freshEmail("refresh"));
    const before = client.cookies.get("agent-mesh.session")!;
    fake.sessions.get(decodeURIComponent(before).replace("sealed:", ""))!.expired = true;
    expect((await client.get("/api/me/agent")).status).toBe(200);
    expect(client.cookies.get("agent-mesh.session")).not.toBe(before);
    expect((await client.get("/api/auth/session")).status).toBe(200);
  });

  it("signs out: revokes the session and clears the cookie", async () => {
    const client = new Client(env);
    await signInWithCode(client, freshEmail("signout"));
    const sid = decodeURIComponent(client.cookies.get("agent-mesh.session")!).replace("sealed:", "");
    expect(await jsonOf(await client.post("/api/auth/sign-out"))).toEqual({ status: "signed_out" });
    expect(client.hasSession).toBe(false);
    expect(fake.sessions.get(sid)!.revoked).toBe(true);
  });

  it("Google: redirects to WorkOS and back to a validated same-origin path", async () => {
    const client = new Client(env);
    const start = await client.get(`/api/auth/google?return=${encodeURIComponent("//evil.example")}`);
    expect(start.status).toBe(302);
    const location = new URL(start.headers.get("location")!);
    expect(location.searchParams.get("provider")).toBe("GoogleOAuth");
    expect(location.searchParams.get("redirect_uri")).toBe("http://localhost:8787/api/auth/callback");
    const state = location.searchParams.get("state")!;

    // A callback without our state cookie fails.
    expect((await new Client(env).get(`/api/auth/callback?code=x&state=${state}`)).headers.get("location")).toBe(`${WEB}/sign-in?error=google_failed`);

    fake.oauthCodes.set("g1", freshEmail("google"));
    const done = await client.get(`/api/auth/callback?code=g1&state=${state}`);
    expect(done.status).toBe(302);
    expect(done.headers.get("location")).toBe(`${WEB}/`);
    expect(client.hasSession).toBe(true);

    const c2 = new Client(env);
    const s2 = new URL((await c2.get("/api/auth/google?return=/settings")).headers.get("location")!).searchParams.get("state");
    fake.oauthCodes.set("g2", freshEmail("google"));
    expect((await c2.get(`/api/auth/callback?code=g2&state=${s2}`)).headers.get("location")).toBe(`${WEB}/settings`);
  });

  it("forgot and reset password", async () => {
    const email = freshEmail("reset");
    await signInWithCode(new Client(env), email);
    expect(await jsonOf(await new Client(env).post("/api/auth/password/forgot", { email }))).toEqual({ status: "sent" });
    expect(await jsonOf(await new Client(env).post("/api/auth/password/forgot", { email: freshEmail("nobody") }))).toEqual({ status: "sent" });
    const token = lastCode(email, "reset");
    const weak = await new Client(env).post("/api/auth/password/reset", { token, password: "short" });
    expect(weak.status).toBe(400);
    expect((await jsonOf(weak)).error).toMatchObject({ code: "weak_password", field: "password" });
    const client = new Client(env);
    expect(await jsonOf(await client.post("/api/auth/password/reset", { token, password: "A-much-better-pass-1" }))).toMatchObject({ status: "signed_in" });
    expect(client.hasSession).toBe(true);
  });

  it("returns the agreed errors", async () => {
    const c = new Client(env);
    expect(await jsonOf(await c.post("/api/auth/sign-up", { email: "not-an-email", password: "x" }))).toEqual({
      error: { code: "invalid_email", message: "Enter a valid email address.", field: "email" },
    });
    const weak = await c.post("/api/auth/sign-up", { email: freshEmail("weak"), password: "short" });
    expect(weak.status).toBe(400);
    expect((await jsonOf(weak)).error).toMatchObject({ code: "weak_password", message: "Password must be at least 10 characters.", field: "password" });
    const email = freshEmail("wrongcode");
    await c.post("/api/auth/code/send", { email });
    const wrong = await c.post("/api/auth/code/verify", { email, code: "000000" });
    expect(wrong.status).toBe(401);
    expect((await jsonOf(wrong)).error.code).toBe("invalid_code");
    const res = await new Client(testEnv({ WORKOS_API_KEY: undefined })).post("/api/auth/code/send", { email });
    expect(res.status).toBe(503);
    expect((await jsonOf(res)).error.code).toBe("not_configured");
  });

  it("rate-limits code sends per email (429 with Retry-After)", async () => {
    const email = freshEmail("flood");
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await new Client(env).post("/api/auth/code/send", { email })).status);
    const blocked = await new Client(env).post("/api/auth/code/send", { email });
    expect([...statuses, blocked.status]).toEqual([200, 200, 200, 200, 200, 429]);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await jsonOf(blocked)).error.code).toBe("rate_limited");
  });

  it("webhooks: verified, applied once per event id, and mirror memberships", async () => {
    const send = (event: unknown, sig = "valid:whsec_fake") =>
      new Client(env).request("POST", "/api/workos/webhooks", JSON.stringify(event), { "workos-signature": sig });
    const user = { id: `user_wh_${RUN}_${n++}`, email: freshEmail("webhook"), emailVerified: true, name: "Hook", firstName: null, lastName: null, profilePictureUrl: null };
    const created = { id: `event_${RUN}_${n++}`, event: "user.created", data: user };
    expect((await send(created, "forged")).status).toBe(401);
    expect(await jsonOf(await send(created))).toEqual({ ok: true, duplicate: false });
    expect(await jsonOf(await send(created))).toEqual({ ok: true, duplicate: true });
    expect((await db.select().from(schema.user).where(eq(schema.user.id, user.id)))[0]?.email).toBe(user.email);

    fake.users.set(user.id, { id: user.id, email: user.email, emailVerified: true, name: "Hook" });
    const org = { id: `org_wh_${RUN}_${n++}`, name: "Acme", externalId: null };
    fake.orgs.set(org.id, org);
    const membership = { id: `om_wh_${RUN}_${n++}`, organizationId: org.id, userId: user.id, status: "active", role: { slug: "admin" } };
    await send({ id: `event_${RUN}_${n++}`, event: "organization_membership.created", data: membership });
    const [row] = await db.select().from(schema.member).where(and(eq(schema.member.id, membership.id), eq(schema.member.userId, user.id)));
    expect(row).toMatchObject({ organizationId: `org_${org.id}`, role: "admin" });
    await send({ id: `event_${RUN}_${n++}`, event: "organization_membership.deleted", data: membership });
    expect(await db.select().from(schema.member).where(eq(schema.member.id, membership.id))).toEqual([]);
  });

  it("approval decisions: concurrent approves replay a held tool call once; reject runs nothing", async () => {
    const claims: string[] = [];
    const actor = {
      fetch: async () => Response.json({ ok: true, actor: "stub" }),
      claimIdempotencyKey: async (key: string) => (claims.includes(key) ? false : (claims.push(key), true)),
      recordCloudTurn: async () => ({ messageId: "m" }),
      notifyApprovalResolved: async () => {},
    };
    const env2 = testEnv({ AGENT_ACTOR: { idFromName: (name: string) => name, get: () => actor } } as unknown as Partial<Env>);
    const owner = new Client(env2);
    await signInWithCode(owner, freshEmail("approver"));
    const agent = (await jsonOf(await owner.get("/api/me/agent"))).agent as { id: string; organizationId: string };

    // A call the gate held, as gateToolCall + createPendingApproval store it.
    async function held(label: string) {
      const approvalId = `appr_tool_${label}_${RUN}_${n++}`;
      const threadId = `thr_${approvalId}`;
      const taskId = `task_${approvalId}`;
      await db.insert(schema.threads).values({ id: threadId, organizationId: agent.organizationId, agentId: agent.id, title: "t", doKey: agent.id });
      await db.insert(schema.tasks).values({ id: taskId, organizationId: agent.organizationId, threadId, targetAgentId: agent.id, status: "waiting_for_approval", prompt: "GMAIL_SEND_EMAIL" });
      await db.insert(schema.approvals).values({
        id: approvalId,
        organizationId: agent.organizationId,
        taskId,
        agentId: agent.id,
        action: "GMAIL_SEND_EMAIL",
        reason: "held",
        payload: {
          kind: "composio_tool_call",
          source: "cloud_agent",
          toolSlug: "GMAIL_SEND_EMAIL",
          arguments: { to: "bob@example.test" },
          toolClass: "external",
          approvalPolicy: "external_actions",
          idempotencyKey: `toolcall_${approvalId}`,
          threadId,
          taskId,
        },
      });
      return { approvalId, taskId };
    }
    const taskStatus = async (taskId: string) => (await db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId)))[0]!.status;
    const audits = (approvalId: string) => db.select().from(schema.auditLogs).where(eq(schema.auditLogs.resourceId, approvalId));

    const a = await held("approve");
    const decide = () => owner.post(`/api/approvals/${a.approvalId}/decide`, { decision: "approved" });
    const statuses = (await Promise.all([decide(), decide()])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(claims).toEqual([`toolcall_${a.approvalId}`]);
    expect((await audits(a.approvalId)).map((r) => r.action).sort()).toEqual(["approval.approved", "approval.replayed"]);
    // No COMPOSIO_API_KEY here, so the one replay failed after claiming its key: the task is failed.
    expect(await taskStatus(a.taskId)).toBe("failed");

    const r = await held("reject");
    const rejected = await owner.post(`/api/approvals/${r.approvalId}/decide`, { decision: "rejected", note: "No" });
    expect(await jsonOf(rejected)).toMatchObject({ ok: true, outcome: { status: "rejected", note: "No" } });
    expect(claims).toHaveLength(1);
    expect(await taskStatus(r.taskId)).toBe("cancelled");
  });

  it("development sign-in works only when ENVIRONMENT is exactly development", async () => {
    const dev = new Client(testEnv({ ENVIRONMENT: "development", WORKOS_API_KEY: undefined }));
    expect(await jsonOf(await dev.post("/api/dev/sign-in", { email: freshEmail("dev"), name: "Dev" }))).toMatchObject({ status: "signed_in", user: { name: "Dev" } });
    expect((await dev.get("/api/me/agent")).status).toBe(200);

    for (const ENVIRONMENT of ["production", "Development"]) {
      const c = new Client(testEnv({ ENVIRONMENT }));
      expect((await c.post("/api/dev/sign-in", { email: freshEmail("dev") })).status).toBe(404);
      c.cookies = new Map(dev.cookies); // a development cookie is ignored outside development
      expect((await c.get("/api/auth/session")).status).toBe(401);
    }
  });
});
