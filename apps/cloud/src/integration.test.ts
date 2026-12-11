import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb, schema, type MeshDb } from "@agent-mesh/db";
import { decideSend, decideVerify, emptyLimitState, recordVerify, type LimitState } from "./auth-limits.js";
import type { Env } from "./env.js";
import worker from "./index.js";
import { ensurePersonalWorkspace, personalWorkspaceIds, resolveActiveOrganizationId } from "./personal-workspace.js";

/**
 * End-to-end auth tests: the real Worker app (Hono + Better Auth) against real Postgres with the
 * committed migrations applied. Cloudflare bindings are in-memory fakes; emailed codes are read
 * from the fake send_email binding. Runs when TEST_DATABASE_URL is set (CI provides Postgres).
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;
const ORIGIN = "http://localhost:5173";

const sentEmails: { to: string; subject: string; text: string }[] = [];

function memoryLimiterNamespace() {
  const states = new Map<string, LimitState>();
  const limiter = (name: string) => ({
    async trySend() {
      const { state, ...d } = decideSend(states.get(name) ?? emptyLimitState(), Date.now());
      states.set(name, state);
      return d;
    },
    async checkVerify() {
      return decideVerify(states.get(name) ?? emptyLimitState(), Date.now());
    },
    async recordVerify(ok: boolean) {
      states.set(name, recordVerify(states.get(name) ?? emptyLimitState(), ok, Date.now()));
    },
  });
  return { idFromName: (name: string) => name, get: (id: string) => limiter(id) };
}

function testEnv(): Env {
  return {
    ENVIRONMENT: "production",
    DATABASE_URL,
    BETTER_AUTH_SECRET: "integration-test-secret-0123456789abcdef",
    BETTER_AUTH_URL: "http://localhost:8787",
    WEB_ORIGIN: ORIGIN,
    CF_AI_GATEWAY_ID: "mandate",
    EMAIL_FROM: "Agent Mesh <login@example.test>",
    EMAIL: {
      send: async (m: { to: string; subject: string; text: string }) => {
        sentEmails.push(m);
        return { messageId: `m_${sentEmails.length}` };
      },
    },
    AUTH_RATE_LIMITER: { limit: async () => ({ success: true }) },
    AUTH_LIMITER: memoryLimiterNamespace(),
    AGENT_ACTOR: {
      idFromName: (n: string) => n,
      get: () => ({ fetch: async () => Response.json({ ok: true, actor: "stub" }) }),
    },
  } as unknown as Env;
}

/** A browser-like client: keeps the session cookie and sends the trusted Origin. */
class Client {
  cookies = new Map<string, string>();
  constructor(private env: Env) {}

  async request(method: string, path: string, body?: unknown) {
    const headers = new Headers({ origin: ORIGIN, "cf-connecting-ip": "203.0.113.10" });
    if (body !== undefined) headers.set("content-type", "application/json");
    if (this.cookies.size) {
      headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    }
    const res = await worker.fetch(
      new Request(`http://localhost:8787${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      this.env,
      { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
    );
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const [name, ...value] = pair!.split("=");
      if (c.toLowerCase().includes("max-age=0")) this.cookies.delete(name!.trim());
      else this.cookies.set(name!.trim(), value.join("="));
    }
    return res;
  }
  post = (path: string, body: unknown = {}) => this.request("POST", path, body);
  get = (path: string) => this.request("GET", path);
  get hasSession() {
    return [...this.cookies.keys()].some((k) => k.includes("session_token"));
  }
}

function lastCodeFor(email: string, purpose: "sign-in" | "email verification") {
  const mail = [...sentEmails].reverse().find((m) => m.to === email && m.subject.includes(purpose));
  const code = mail?.text.match(/\b(\d{8})\b/)?.[1];
  if (!code) throw new Error(`no ${purpose} code emailed to ${email}`);
  return code;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper for JSON bodies
const jsonOf = async (res: Response): Promise<any> => res.json();

let seq = 0;
const freshEmail = (label: string) => `${label}-${Date.now()}-${seq++}@example.test`;

describe.skipIf(!DATABASE_URL)("auth + workspaces against Postgres", () => {
  let db: MeshDb;
  let env: Env;

  beforeAll(async () => {
    db = createDb(DATABASE_URL!);
    await migrate(db, {
      migrationsFolder: fileURLToPath(new URL("../../../packages/db/drizzle", import.meta.url)),
    });
    env = testEnv();
  });
  afterAll(async () => {
    await db?.$client.end();
  });

  const userByEmail = async (email: string) =>
    (await db.select().from(schema.user).where(eq(schema.user.email, email)))[0];
  const membersOf = async (organizationId: string) =>
    db.select().from(schema.member).where(eq(schema.member.organizationId, organizationId));

  async function signInWithCode(client: Client, email: string) {
    expect((await client.post("/api/auth/email-otp/send-verification-otp", { email, type: "sign-in" })).status).toBe(200);
    const res = await client.post("/api/auth/sign-in/email-otp", { email, otp: lastCodeFor(email, "sign-in") });
    expect(res.status).toBe(200);
    return res;
  }

  it("password sign-up: no session until the emailed code is verified with the same password", async () => {
    const email = freshEmail("signup");
    const client = new Client(env);

    const signUp = await client.post("/api/auth/sign-up/email", { email, password: "Correct-horse-1", name: "New" });
    expect(signUp.status).toBe(200);
    expect((await jsonOf(signUp)).token).toBeNull();
    expect(client.hasSession).toBe(false);
    expect((await userByEmail(email))!.emailVerified).toBe(false);
    expect(await db.select().from(schema.member).where(eq(schema.member.userId, (await userByEmail(email))!.id))).toEqual([]);

    // Password sign-in is refused until the email is verified.
    expect((await client.post("/api/auth/sign-in/email", { email, password: "Correct-horse-1" })).status).toBe(403);

    const code = lastCodeFor(email, "email verification");
    const verify = await client.post("/api/auth/email-otp/verify-email", { email, otp: code, password: "Correct-horse-1" });
    expect(verify.status).toBe(200);
    expect(client.hasSession).toBe(true);

    const me = await client.get("/api/me/agent");
    expect(me.status).toBe(200);
    const user = (await userByEmail(email))!;
    expect((await jsonOf(me)).agent.organizationId).toBe(personalWorkspaceIds(user.id).organizationId);

    // The password works from now on.
    const again = new Client(env);
    expect((await again.post("/api/auth/sign-in/email", { email, password: "Correct-horse-1" })).status).toBe(200);
  });

  it("sign-up responds the same whether or not the email already has an account", async () => {
    const existing = freshEmail("existing");
    await new Client(env).post("/api/auth/sign-up/email", { email: existing, password: "First-pass-123", name: "A" });

    const shape = async (email: string) => {
      const client = new Client(env);
      const res = await client.post("/api/auth/sign-up/email", { email, password: "Other-pass-456", name: "B" });
      const body = await jsonOf(res);
      return {
        status: res.status,
        token: body.token,
        keys: Object.keys(body).sort(),
        userKeys: Object.keys(body.user).sort(),
        emailVerified: body.user.emailVerified,
        session: client.hasSession,
      };
    };
    expect(await shape(existing)).toEqual(await shape(freshEmail("brand-new")));
  });

  it("blocks the pre-hijack attack end to end", async () => {
    const victim = freshEmail("victim");
    const attacker = new Client(env);

    // 1. The attacker signs up with the victim's email and their own password.
    await attacker.post("/api/auth/sign-up/email", { email: victim, password: "Attacker-pass-1", name: "Victim" });
    const preUser = (await userByEmail(victim))!;
    // 2. No session and no workspace for the unverified account, so nothing to invite into.
    expect(attacker.hasSession).toBe(false);
    expect((await attacker.post("/api/auth/sign-in/email", { email: victim, password: "Attacker-pass-1" })).status).toBe(403);
    expect(await db.select().from(schema.organization).where(eq(schema.organization.id, personalWorkspaceIds(preUser.id).organizationId))).toEqual([]);

    // Legacy data from before this fix: the account already owns its workspace and the
    // attacker's second account was added to it.
    const accomplice = freshEmail("accomplice");
    await signInWithCode(new Client(env), accomplice);
    const accompliceUser = (await userByEmail(accomplice))!;
    const victimOrg = personalWorkspaceIds(preUser.id).organizationId;
    await db.insert(schema.organization).values({ id: victimOrg, name: "Personal workspace", slug: personalWorkspaceIds(preUser.id).slug });
    await db.insert(schema.member).values([
      { id: `mem_owner_${preUser.id}`, organizationId: victimOrg, userId: preUser.id, role: "owner" },
      { id: `mem_acc_${preUser.id}`, organizationId: victimOrg, userId: accompliceUser.id, role: "owner" },
    ]);

    // 3. The victim asks for a verification code and verifies with their own password: refused,
    //    because the stored password is the attacker's. The account stays unverified.
    const victimClient = new Client(env);
    await victimClient.post("/api/auth/email-otp/send-verification-otp", { email: victim, type: "email-verification" });
    const verify = await victimClient.post("/api/auth/email-otp/verify-email", {
      email: victim,
      otp: lastCodeFor(victim, "email verification"),
      password: "Victims-own-pass-9",
    });
    expect(verify.status).toBe(400);
    expect((await userByEmail(victim))!.emailVerified).toBe(false);

    // 4. The victim signs in by code: the attacker's password and everything granted before the
    //    proof are gone, and the victim gets a fresh workspace with only themselves in it.
    await signInWithCode(victimClient, victim);
    expect((await attacker.post("/api/auth/sign-in/email", { email: victim, password: "Attacker-pass-1" })).status).toBe(401);
    const accounts = await db.select().from(schema.account).where(eq(schema.account.userId, preUser.id));
    expect(accounts).toEqual([]);
    expect((await membersOf(victimOrg)).map((m) => m.userId)).toEqual([preUser.id]);

    const me = await victimClient.get("/api/me/agent");
    expect(me.status).toBe(200);
    expect((await jsonOf(me)).agent.organizationId).toBe(victimOrg);
  });

  it("does not re-grant a removed personal-workspace membership", async () => {
    const email = freshEmail("removed");
    await signInWithCode(new Client(env), email);
    const user = (await userByEmail(email))!;
    const orgId = personalWorkspaceIds(user.id).organizationId;
    expect(await membersOf(orgId)).toHaveLength(1);

    await db.delete(schema.member).where(eq(schema.member.organizationId, orgId));
    expect(await ensurePersonalWorkspace(db, user.id)).toBeNull();
    expect(await resolveActiveOrganizationId(db, user.id)).toBeNull();
    expect(await membersOf(orgId)).toEqual([]);

    // A new session gets no active organization instead of the old workspace.
    const client = new Client(env);
    await signInWithCode(client, email);
    expect((await client.get("/api/me/agent")).status).toBe(403);
  });

  it("keeps a personal agent private to its owner, even within the same org", async () => {
    const owner = new Client(env);
    const ownerEmail = freshEmail("owner");
    await signInWithCode(owner, ownerEmail);
    const ownerAgent = (await jsonOf(await owner.get("/api/me/agent"))).agent as { id: string; organizationId: string };

    // A second member of the owner's org, with that org active.
    const other = new Client(env);
    const otherEmail = freshEmail("member");
    await signInWithCode(other, otherEmail);
    const otherUser = (await userByEmail(otherEmail))!;
    await db.insert(schema.member).values({ id: `mem_${otherUser.id}`, organizationId: ownerAgent.organizationId, userId: otherUser.id, role: "member" });
    expect((await other.post("/api/auth/organization/set-active", { organizationId: ownerAgent.organizationId })).status).toBe(200);

    const base = `/api/agents/${ownerAgent.id}`;
    expect((await other.post(`${base}/chat`, { prompt: "hi" })).status).toBe(404);
    expect((await other.get(`${base}/status`)).status).toBe(404);
    expect((await other.get(`${base}/threads`)).status).toBe(404);
    expect((await other.post(`/api/routines/trigger`, { agentId: ownerAgent.id, prompt: "x", routineId: "r" })).status).toBe(404);
    expect((await owner.get(`${base}/status`)).status).toBe(200);

    // Onboarding's Composio endpoints, and the profile PATCH, never reach the owner's agent.
    expect((await other.get(`${base}/composio/toolkits`)).status).toBe(404);
    expect((await other.post(`${base}/composio/connect`, { toolkit: "gmail", callbackUrl: "http://localhost:5173/welcome" })).status).toBe(404);
    const patched = await other.request("PATCH", "/api/me/agent", { name: "Hijacked" });
    expect(patched.status).not.toBe(200);
    const ownerAfter = (await jsonOf(await owner.get("/api/me/agent"))).agent as { name: string };
    expect(ownerAfter.name).not.toBe("Hijacked");

    // Approvals on the personal agent are visible to and decidable by the owner only.
    const taskId = `task_${otherUser.id}`;
    await db.insert(schema.threads).values({
      id: `thr_${taskId}`,
      organizationId: ownerAgent.organizationId,
      agentId: ownerAgent.id,
      title: "test",
      doKey: ownerAgent.id,
    });
    await db.insert(schema.tasks).values({
      id: taskId,
      organizationId: ownerAgent.organizationId,
      threadId: `thr_${taskId}`,
      targetAgentId: ownerAgent.id,
      prompt: "send email",
      idempotencyKey: `it_${taskId}`,
    });
    await db.insert(schema.approvals).values({
      id: `apr_${taskId}`,
      organizationId: ownerAgent.organizationId,
      taskId,
      agentId: ownerAgent.id,
      action: "send_email",
      reason: "test",
    });
    const seen = async (client: Client) =>
      ((await jsonOf(await client.get("/api/approvals"))).approvals as { id: string }[]).map((a) => a.id);
    expect(await seen(owner)).toContain(`apr_${taskId}`);
    expect(await seen(other)).not.toContain(`apr_${taskId}`);
    expect((await other.post(`/api/approvals/apr_${taskId}/decide`, { decision: "approved" })).status).toBe(404);
    const stillPending = await db.select().from(schema.approvals).where(and(eq(schema.approvals.id, `apr_${taskId}`), eq(schema.approvals.status, "pending")));
    expect(stillPending).toHaveLength(1);
  });
});
