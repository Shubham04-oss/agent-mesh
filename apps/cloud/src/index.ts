import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { and, desc, eq, ne, or } from "drizzle-orm";
import { ComposioWebhookPayloadError, type IncomingTriggerPayload } from "@composio/core";
import { schema } from "@agent-mesh/db";
import {
  OfflinePolicySchema,
  TaskDispatchFrameSchema,
} from "@agent-mesh/shared";
import { withDb } from "./db.js";
import { authRoutes, devAuthRoutes } from "./auth/routes.js";
import { loadSession } from "./auth/session.js";
import { applyWorkOSEvent } from "./auth/webhooks.js";
import { createWorkOSClient } from "./auth/workos.js";
import {
  buildTriggerQueueMessage,
  composioClientErrorStatus,
  createComposio,
  resolveAgentSession,
} from "./composio/index.js";
import { AgentActorDO } from "./durable-objects/agent-actor.js";
import { AgentSandbox } from "./durable-objects/agent-sandbox.js";
import type { Env, TriggerQueueMessage } from "./env.js";
import { canAccessAgent, isAgentOwner, type AgentAccessRow } from "./agent-access.js";
import { AuthLimiterDO } from "./durable-objects/auth-limiter.js";
import { applyAgentProfilePatch, connectedToolkitSlugs, ONBOARDING_TOOLKITS } from "./agent-profile.js";
import {
  ensureDefaultAgentHomeInR2,
  listAgentHomeFiles,
  readAgentHomeFile,
  writeAgentHomeFile,
} from "./mastra/home.js";
import { runMastraTurn } from "./mastra/runner.js";
import { checkMcpRequest, finishApproval } from "./tool-approvals.js";
import { AgentRoutineWorkflow } from "./workflows/agent-routine.js";

const app = new Hono<{
  Bindings: Env;
  Variables: { organizationId: string | null; userId: string | null };
}>();

app.use(
  "/api/*",
  cors({
    // Only allowlisted web origins (WEB_ORIGIN, comma-separated) get credentialed CORS.
    origin: (origin, c) =>
      parseOrigins(c.env.WEB_ORIGIN).includes(origin) ? origin : null,
    credentials: true,
  }),
);

function parseOrigins(value: string | undefined): string[] {
  return (value ?? "").split(",").map((o) => o.trim()).filter(Boolean);
}

/** The caller's WorkOS (or development) session; `setCookie` is set when it was refreshed. */
async function getSessionContext(env: Env, request: Request) {
  const session = await withDb(env, (db) => loadSession(env, db, request));
  return session ?? undefined;
}

/** The fields that decide access to an agent (see canAccessAgent), or undefined if it does not exist. */
async function getAgentAccessRow(env: Env, agentId: string): Promise<AgentAccessRow | undefined> {
  return withDb(env, (db) =>
    db.query.agents.findFirst({
      columns: { organizationId: true, kind: true, ownerUserId: true },
      where: (a, { eq }) => eq(a.id, agentId),
    }),
  );
}

/** Returns the agent's organizationId, or undefined if the agent does not exist. */
async function getAgentOrgId(env: Env, agentId: string) {
  const row = await withDb(env, (db) =>
    db.query.agents.findFirst({
      columns: { organizationId: true },
      where: (a, { eq }) => eq(a.id, agentId),
    }),
  );
  return row?.organizationId;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A daemon token is valid if it matches DAEMON_DEVICE_TOKEN or a non-revoked daemon_devices row in the agent's org. */
async function isValidDaemonToken(env: Env, token: string, agentOrgId: string) {
  // Shared env token skips org scoping, so it is a dev-only convenience.
  if (
    env.ENVIRONMENT === "development" &&
    env.DAEMON_DEVICE_TOKEN &&
    timingSafeEqual(token, env.DAEMON_DEVICE_TOKEN)
  ) {
    return true;
  }
  // NOTE: assumes token_hash = hex SHA-256 of the raw token; nothing writes it yet.
  const tokenHash = await sha256Hex(token);
  const device = await withDb(env, (db) =>
    db.query.daemonDevices.findFirst({
      columns: { id: true },
      where: (d, { and, eq, isNull }) =>
        and(eq(d.tokenHash, tokenHash), eq(d.organizationId, agentOrgId), isNull(d.revokedAt)),
    }),
  );
  return Boolean(device);
}

// Every /api/* route except auth, dev sign-in and the signed webhooks needs a session.
app.use("/api/*", async (c, next) => {
  const path = c.req.path;
  if (
    path.startsWith("/api/auth/") ||
    path === "/api/dev/sign-in" ||
    path === "/api/composio/webhooks" ||
    path === "/api/workos/webhooks"
  ) {
    return next();
  }
  const sessionCtx = await getSessionContext(c.env, c.req.raw);
  if (sessionCtx === undefined) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  c.set("organizationId", sessionCtx.organizationId);
  c.set("userId", sessionCtx.userId);
  await next();
  // A refreshed WorkOS session must be re-set on whatever response the route returned.
  if (sessionCtx.setCookie) {
    c.res = new Response(c.res.body, c.res);
    c.res.headers.append("set-cookie", sessionCtx.setCookie);
  }
});

// Agent-scoped routes: the agent must belong to the session's active organization.
app.use("/api/agents/:agentId/*", async (c, next) => {
  const organizationId = c.get("organizationId");
  if (!organizationId) {
    return c.json({ error: "No active organization" }, 403);
  }
  const agent = await getAgentAccessRow(c.env, c.req.param("agentId"));
  if (!canAccessAgent(agent, { organizationId, userId: c.get("userId") })) {
    return c.json({ error: "Agent not found" }, 404);
  }
  return next();
});

app.get("/health", (c) =>
  c.json({
    ok: true,
    service: "agent-mesh-cloud",
    runtime: "cloudflare-workers",
    environment: c.env.ENVIRONMENT,
  }),
);

// Headless auth on WorkOS (see auth/routes.ts) and the development-only sign-in.
app.route("/api/auth", authRoutes);
app.route("/api/dev", devAuthRoutes);

// WorkOS webhook: verify the signature with the SDK, then update the Postgres mirrors once per event.
app.post("/api/workos/webhooks", async (c) => {
  const secret = c.env.WORKOS_WEBHOOK_SECRET;
  if (!secret || !c.env.WORKOS_API_KEY) {
    return c.json({ error: "WorkOS webhooks are not configured" }, 503);
  }
  const sigHeader = c.req.header("workos-signature");
  if (!sigHeader) return c.json({ error: "Missing signature" }, 401);
  const payload = await c.req.text();
  const workos = createWorkOSClient(c.env);
  let event;
  try {
    event = await workos.webhooks.constructEvent({ payload, sigHeader, secret });
  } catch {
    return c.json({ error: "Invalid signature" }, 401);
  }
  const applied = await withDb(c.env, (db) => applyWorkOSEvent(db, workos, event));
  return c.json({ ok: true, duplicate: !applied });
});

// Persistent Hibernatable WebSocket upgrade into per-agent Durable Object
app.get("/ws/agent/:agentId", async (c) => {
  const agentId = c.req.param("agentId");
  const token =
    c.req.header("Authorization")?.replace(/^Bearer\s+/i, "") ??
    c.req.query("token");

  const agentOrgId = await getAgentOrgId(c.env, agentId);
  if (!agentOrgId) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  // Role is decided here, never by the client: daemon token => daemon, org session => ui.
  let role: "daemon" | "ui" | undefined;
  if (token && (await isValidDaemonToken(c.env, token, agentOrgId))) {
    role = "daemon";
  } else {
    const session = await getSessionContext(c.env, c.req.raw);
    if (session && canAccessAgent(await getAgentAccessRow(c.env, agentId), session)) {
      role = "ui";
    }
  }
  if (!role) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const url = new URL(c.req.url);
  url.searchParams.set("role", role);
  url.searchParams.delete("token");

  const actorId = c.env.AGENT_ACTOR.idFromName(agentId);
  const stub = c.env.AGENT_ACTOR.get(actorId);
  return stub.fetch(new Request(url, c.req.raw));
});

// Returns (or auto-provisions) the signed-in user's single central personal agent for the active org.
app.get("/api/me/agent", async (c) => {
  const organizationId = c.get("organizationId");
  const userId = c.get("userId");
  if (!organizationId || !userId) {
    return c.json({ error: "No active organization" }, 403);
  }

  const agent = await withDb(c.env, async (db) => {
    const existing = await db.query.agents.findFirst({
      where: (a, { and: andOp, eq: eqOp }) =>
        andOp(
          eqOp(a.organizationId, organizationId),
          eqOp(a.ownerUserId, userId),
          eqOp(a.kind, "personal"),
        ),
    });
    if (existing) {
      return existing;
    }

    const userRow = await db.query.user.findFirst({
      columns: { id: true, name: true, email: true },
      where: (u, { eq: eqOp }) => eqOp(u.id, userId),
    });

    // In dev playground on org-demo, let alice@acme.local claim seeded agent-alice once.
    if (
      c.env.ENVIRONMENT === "development" &&
      organizationId === "org-demo" &&
      userRow?.email.toLowerCase() === "alice@acme.local"
    ) {
      const seededAlice = await db.query.agents.findFirst({
        where: (a, { eq: eqOp }) => eqOp(a.id, "agent-alice"),
      });
      if (seededAlice && !seededAlice.ownerUserId) {
        await db
          .update(schema.agents)
          .set({
            ownerUserId: userId,
            runtimeType: "cloudflare_mastra",
            defaultProvider: "mastra",
          })
          .where(eq(schema.agents.id, "agent-alice"));
        // Also ensure seeded peer agent-bob runs web-first in dev playground
        await db
          .update(schema.agents)
          .set({
            runtimeType: "cloudflare_mastra",
            defaultProvider: "mastra",
          })
          .where(eq(schema.agents.id, "agent-bob"));
        return {
          ...seededAlice,
          ownerUserId: userId,
          runtimeType: "cloudflare_mastra" as const,
          defaultProvider: "mastra" as const,
        };
      }
    }

    const displayName = userRow?.name?.trim()
      ? `${userRow.name.trim()}'s Agent`
      : "My Personal Agent";
    const safeSlug = `personal-${userId.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase().slice(0, 32)}`;
    const agentId = `agent_${userId}`;

    await db
      .insert(schema.agents)
      .values({
        id: agentId,
        organizationId,
        ownerUserId: userId,
        name: displayName,
        slug: safeSlug,
        kind: "personal",
        runtimeType: "cloudflare_mastra",
        defaultProvider: "mastra",
        r2HomePrefix: `agents/${agentId}/home/`,
      })
      .onConflictDoNothing();

    return db.query.agents.findFirst({
      where: (a, { eq: eqOp }) => eqOp(a.id, agentId),
    });
  });

  if (!agent) {
    return c.json({ error: "Unable to resolve personal agent" }, 500);
  }

  await ensureDefaultAgentHomeInR2(c.env, {
    agentId: agent.id,
    displayName: agent.name,
    kind: agent.kind,
  });

  return c.json({ agent });
});

// Owner-only profile edits for the personal agent (onboarding + settings): name, avatar,
// approval policy and finishing onboarding. A changed approval policy is audited.
app.patch("/api/me/agent", async (c) => {
  const organizationId = c.get("organizationId");
  const userId = c.get("userId");
  if (!organizationId || !userId) {
    return c.json({ error: "No active organization" }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const result = await withDb(c.env, (db) =>
    applyAgentProfilePatch(
      {
        findPersonalAgent: (orgId, ownerId) =>
          db.query.agents.findFirst({
            where: (a, { and: andOp, eq: eqOp }) =>
              andOp(eqOp(a.organizationId, orgId), eqOp(a.ownerUserId, ownerId), eqOp(a.kind, "personal")),
          }),
        update: async (agentId, orgId, set) => {
          await db
            .update(schema.agents)
            .set(set)
            .where(and(eq(schema.agents.id, agentId), eq(schema.agents.organizationId, orgId)));
        },
        insertAudit: async (row) => {
          await db.insert(schema.auditLogs).values({ id: `aud_${crypto.randomUUID()}`, ...row });
        },
        get: (agentId) => db.query.agents.findFirst({ where: (a, { eq: eqOp }) => eqOp(a.id, agentId) }),
      },
      { organizationId, userId, body },
    ),
  );
  if (result.status !== 200) return c.json({ error: result.error }, result.status);
  return c.json({ agent: result.agent });
});

// Inspect persistent R2 home files (`AGENT.md`, `MEMORY.md`, `workspace/*`) for an agent
app.get("/api/agents/:agentId/home", async (c) => {
  const agentId = c.req.param("agentId");
  const files = await listAgentHomeFiles(c.env, agentId, "work_only");
  const [agentMd, memoryMd] = await Promise.all([
    readAgentHomeFile(c.env, agentId, "AGENT.md", "work_only"),
    readAgentHomeFile(c.env, agentId, "MEMORY.md", "work_only"),
  ]);
  return c.json({
    agentId,
    files,
    agentMarkdown: agentMd.content ?? "",
    memoryMarkdown: memoryMd.content ?? "",
  });
});

const UpdateHomeFileSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
});

app.put("/api/agents/:agentId/home", async (c) => {
  const agentId = c.req.param("agentId");
  const userId = c.get("userId");
  const parsed = UpdateHomeFileSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: z.flattenError(parsed.error) }, 400);
  }
  const ownerUserId = await withDb(c.env, async (db) => {
    const row = await db.query.agents.findFirst({
      columns: { ownerUserId: true },
      where: (a, { eq: eqOp }) => eqOp(a.id, agentId),
    });
    return row?.ownerUserId ?? null;
  });
  if (ownerUserId && ownerUserId !== userId) {
    return c.json({ ok: false, error: "Forbidden: only the agent owner can edit home files" }, 403);
  }
  try {
    const result = await writeAgentHomeFile(
      c.env,
      agentId,
      parsed.data.path,
      parsed.data.content,
      0,
    );
    return c.json(result, result.ok ? 200 : 400);
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      400,
    );
  }
});

// List all agents, teams, and peer grants for the session's active organization
app.get("/api/agents", async (c) => {
  const organizationId = c.get("organizationId");
  if (!organizationId) {
    return c.json({ error: "No active organization" }, 403);
  }

  const data = await withDb(c.env, async (db) => {
    const [agentRows, grantRows, teamRows] = await Promise.all([
      db.query.agents.findMany({
        where: (a, { eq }) => eq(a.organizationId, organizationId),
      }),
      db.query.agentGrants.findMany({
        where: (g, { eq }) => eq(g.organizationId, organizationId),
      }),
      db.query.team.findMany({
        where: (t, { eq }) => eq(t.organizationId, organizationId),
      }),
    ]);
    return { agents: agentRows, grants: grantRows, teams: teamRows };
  });

  return c.json({ organizationId, ...data });
});

// Dev-only convenience: enrolls the signed-in user into the seeded `org-demo` playground org.
app.post("/api/dev/join-demo-org", async (c) => {
  if (c.env.ENVIRONMENT !== "development") {
    return c.json({ error: "Not found" }, 404);
  }
  const userId = c.get("userId");
  if (!userId) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  await withDb(c.env, async (db) => {
    await db
      .insert(schema.member)
      .values({
        id: `mem_demo_${userId}`,
        organizationId: "org-demo",
        userId,
        role: "owner",
      })
      .onConflictDoNothing();
  });

  return c.json({ ok: true, organizationId: "org-demo" });
});

// Live status of an agent's Durable Object + connected local BYOS daemon
app.get("/api/agents/:agentId/status", async (c) => {
  const agentId = c.req.param("agentId");
  const actorId = c.env.AGENT_ACTOR.idFromName(agentId);
  const stub = c.env.AGENT_ACTOR.get(actorId);
  const res = await stub.fetch("https://agent-actor/status");
  return c.json(await res.json());
});

// List hot thread sessions stored in this agent's Durable Object SQLite
app.get("/api/agents/:agentId/threads", async (c) => {
  const agentId = c.req.param("agentId");
  const actorId = c.env.AGENT_ACTOR.idFromName(agentId);
  const stub = c.env.AGENT_ACTOR.get(actorId);
  const res = await stub.fetch("https://agent-actor/threads");
  return c.json(await res.json());
});

// Read hot chat messages & tool streams for a thread directly from Durable Object SQLite
app.get("/api/agents/:agentId/threads/:threadId/messages", async (c) => {
  const agentId = c.req.param("agentId");
  const threadId = c.req.param("threadId");
  const actorId = c.env.AGENT_ACTOR.idFromName(agentId);
  const stub = c.env.AGENT_ACTOR.get(actorId);
  const res = await stub.fetch(
    `https://agent-actor/threads/${encodeURIComponent(threadId)}/messages`,
  );
  return c.json(await res.json());
});

// Cold-archive an inactive thread from Durable Object SQLite to Cloudflare R2
app.post("/api/agents/:agentId/threads/:threadId/archive", async (c) => {
  const agentId = c.req.param("agentId");
  const threadId = c.req.param("threadId");
  const actorId = c.env.AGENT_ACTOR.idFromName(agentId);
  const stub = c.env.AGENT_ACTOR.get(actorId);
  const res = await stub.fetch(
    `https://agent-actor/threads/${encodeURIComponent(threadId)}/archive?agentId=${encodeURIComponent(agentId)}`,
    { method: "POST" },
  );
  return c.json(await res.json());
});

// Dispatch a task to an agent (online local BYOS daemon or offline durable inbox)
app.post("/api/agents/:agentId/tasks", async (c) => {
  const agentId = c.req.param("agentId");
  const body = await c.req.json<Record<string, unknown>>();
  // API callers start a fresh root task; peer provenance is only set by AgentActorDO.
  const parsed = TaskDispatchFrameSchema.safeParse({
    ...body,
    type: "task.dispatch",
    agentId,
    fromAgentId: null,
    parentTaskId: undefined,
    hopDepth: 0,
    rootTaskId: typeof body.taskId === "string" ? body.taskId : undefined,
  });

  if (!parsed.success) {
    return c.json({ error: z.flattenError(parsed.error) }, 400);
  }

  const actorId = c.env.AGENT_ACTOR.idFromName(agentId);
  const stub = c.env.AGENT_ACTOR.get(actorId);
  const result = await stub.dispatchTask(parsed.data);
  return c.json({ taskId: parsed.data.taskId, ...result }, 202);
});

// Trigger a durable cloud-owned routine via Cloudflare Workflows
const TriggerRoutineSchema = z.object({
  routineId: z.string().min(1),
  agentId: z.string().min(1),
  prompt: z.string().min(1),
  offlinePolicy: OfflinePolicySchema.default("queue_for_local"),
  provider: z.enum(["claude", "codex", "gemini", "mastra"]).default("claude"),
});

app.post("/api/routines/trigger", async (c) => {
  const parsed = TriggerRoutineSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: z.flattenError(parsed.error) }, 400);
  }

  const organizationId = c.get("organizationId");
  if (!organizationId) {
    return c.json({ error: "No active organization" }, 403);
  }
  const agent = await getAgentAccessRow(c.env, parsed.data.agentId);
  if (!canAccessAgent(agent, { organizationId, userId: c.get("userId") })) {
    return c.json({ error: "Agent not found" }, 404);
  }

  const instance = await c.env.AGENT_ROUTINE_WORKFLOW.create({
    params: { ...parsed.data, organizationId },
  });

  return c.json({ workflowInstanceId: instance.id, status: "started" }, 202);
});

// Live Mastra Cloud Agent chat (supports both SSE streaming & JSON)
const AgentChatSchema = z.object({
  prompt: z.string().min(1),
  threadId: z.string().min(1).default("default-cloud-thread"),
});

app.post("/api/agents/:agentId/chat", async (c) => {
  const agentId = c.req.param("agentId");
  const organizationId = c.get("organizationId")!; // enforced by /api/agents/:agentId/* middleware
  const userId = c.get("userId");

  const parsed = AgentChatSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: z.flattenError(parsed.error) }, 400);
  }
  // The middleware already checked access; owner-only tools additionally need the personal owner.
  const isOwnerTurn = isAgentOwner(await getAgentAccessRow(c.env, agentId), userId);

  const wantsStream =
    c.req.query("stream") === "true" ||
    (c.req.header("accept") ?? "").includes("text/event-stream");

  if (wantsStream) {
    return streamSSE(c, async (stream) => {
      try {
        await runMastraTurn({
          env: c.env,
          organizationId,
          agentId,
          threadId: parsed.data.threadId,
          prompt: parsed.data.prompt,
          userId,
          isOwnerTurn,
          onEvent: async (evt) => {
            await stream.writeSSE({
              event: evt.type,
              data: JSON.stringify(evt),
            });
          },
        });
      } catch (err) {
        await stream.writeSSE({
          event: "error",
          data: JSON.stringify({
            type: "error",
            message: err instanceof Error ? err.message : String(err),
          }),
        });
      }
    });
  }

  const result = await runMastraTurn({
    env: c.env,
    organizationId,
    agentId,
    threadId: parsed.data.threadId,
    prompt: parsed.data.prompt,
    userId,
    isOwnerTurn,
  });
  return c.json(result);
});

// Cloud System Agent shortcut (Mastra -> Cloudflare AI Gateway -> AWS Bedrock / GCP Vertex)
app.post("/api/system-agent/chat", async (c) => {
  const organizationId = c.get("organizationId");
  if (!organizationId) {
    return c.json({ error: "No active organization" }, 403);
  }
  const parsed = AgentChatSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: z.flattenError(parsed.error) }, 400);
  }

  const systemAgent = await withDb(c.env, (db) =>
    db.query.agents.findFirst({
      columns: { id: true },
      where: (a, { and: andOp, eq: eqOp }) =>
        andOp(eqOp(a.organizationId, organizationId), eqOp(a.kind, "system")),
    }),
  );
  if (!systemAgent) {
    return c.json({ error: "No system agent configured for organization" }, 404);
  }

  const result = await runMastraTurn({
    env: c.env,
    organizationId,
    agentId: systemAgent.id,
    threadId: parsed.data.threadId,
    prompt: parsed.data.prompt,
    userId: c.get("userId"),
  });
  return c.json(result);
});

// Org Approval Inbox (human-in-the-loop gates requested by Mastra or BYOS agents)
app.get("/api/approvals", async (c) => {
  const organizationId = c.get("organizationId");
  const userId = c.get("userId");
  if (!organizationId || !userId) {
    return c.json({ error: "No active organization" }, 403);
  }

  // Only approvals of agents the caller can access (personal agents: owner only).
  const rows = await withDb(c.env, (db) =>
    db
      .select({ approval: schema.approvals })
      .from(schema.approvals)
      .innerJoin(schema.agents, eq(schema.agents.id, schema.approvals.agentId))
      .where(
        and(
          eq(schema.approvals.organizationId, organizationId),
          eq(schema.agents.organizationId, organizationId),
          or(ne(schema.agents.kind, "personal"), eq(schema.agents.ownerUserId, userId)),
        ),
      )
      .orderBy(desc(schema.approvals.createdAt))
      .limit(50)
      .then((r) => r.map((row) => row.approval)),
  );
  return c.json({ approvals: rows });
});

const DecideApprovalSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  note: z.string().optional(),
});

app.post("/api/approvals/:approvalId/decide", async (c) => {
  const organizationId = c.get("organizationId");
  const userId = c.get("userId");
  if (!organizationId || !userId) {
    return c.json({ error: "No active organization" }, 403);
  }

  const parsed = DecideApprovalSchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!parsed.success) {
    return c.json({ error: z.flattenError(parsed.error) }, 400);
  }

  const approvalId = c.req.param("approvalId");
  const updated = await withDb(c.env, async (db) => {
    const existing = await db.query.approvals.findFirst({
      where: (row, { and: andOp, eq: eqOp }) =>
        andOp(
          eqOp(row.id, approvalId),
          eqOp(row.organizationId, organizationId),
        ),
    });
    if (!existing) return null;
    const agent = await db.query.agents.findFirst({
      columns: { organizationId: true, kind: true, ownerUserId: true },
      where: (a, { eq: eqOp }) => eqOp(a.id, existing.agentId),
    });
    if (!canAccessAgent(agent, { organizationId, userId })) return null;
    if (existing.status !== "pending") return { alreadyDecided: true as const, existing };

    const decidedAt = new Date();
    // Only the request that moves it out of `pending` decides (and may replay a held tool call).
    const [won] = await db
      .update(schema.approvals)
      .set({
        status: parsed.data.decision,
        decidedByUserId: userId,
        decidedAt,
      })
      .where(
        and(
          eq(schema.approvals.id, approvalId),
          eq(schema.approvals.organizationId, organizationId),
          eq(schema.approvals.status, "pending"),
        ),
      )
      .returning({ id: schema.approvals.id });
    if (!won) return { alreadyDecided: true as const, existing };

    // The task waits only while one of its approvals is pending (a failed replay marks it failed later).
    const stillPending = await db.query.approvals.findFirst({
      columns: { id: true },
      where: (row, { and: andOp, eq: eqOp }) =>
        andOp(eqOp(row.taskId, existing.taskId), eqOp(row.status, "pending")),
    });
    if (!stillPending) {
      await db
        .update(schema.tasks)
        .set({ status: parsed.data.decision === "approved" ? "completed" : "cancelled", updatedAt: decidedAt })
        .where(and(eq(schema.tasks.id, existing.taskId), eq(schema.tasks.status, "waiting_for_approval")));
    }

    await db.insert(schema.auditLogs).values({
      id: `aud_${crypto.randomUUID()}`,
      organizationId,
      actorUserId: userId,
      action: `approval.${parsed.data.decision}`,
      resourceType: "approval",
      resourceId: approvalId,
      metadata: {
        taskId: existing.taskId,
        agentId: existing.agentId,
        note: parsed.data.note ?? null,
      },
    });

    return { alreadyDecided: false as const, existing };
  });

  if (!updated) {
    return c.json({ error: "Approval not found" }, 404);
  }
  if (updated.alreadyDecided) {
    return c.json({ error: "Approval already decided", status: updated.existing.status }, 409);
  }

  // Replays a held tool call and notifies sockets; waitUntil finishes it if the approver's tab closes.
  const finished = finishApproval(c.env, updated.existing, parsed.data.decision, userId, parsed.data.note);
  c.executionCtx.waitUntil(finished);
  const outcome = await finished;

  return c.json({
    ok: true,
    approvalId,
    decision: parsed.data.decision,
    ...(outcome ? { outcome } : {}),
  });
});

// Composio: account connection + trigger management (session auth + agent-org middleware above)

const ComposioConnectSchema = z.object({
  toolkit: z.string().min(1),
  callbackUrl: z.url().optional(),
});

app.post("/api/agents/:agentId/composio/connect", async (c) => {
  const parsed = ComposioConnectSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: z.flattenError(parsed.error) }, 400);
  }
  const { toolkit, callbackUrl } = parsed.data;
  // OAuth returns the user to callbackUrl, so only our own web origins are allowed (no open redirect).
  if (callbackUrl && !parseOrigins(c.env.WEB_ORIGIN).includes(new URL(callbackUrl).origin)) {
    return c.json({ error: "callbackUrl must be on an allowed web origin (WEB_ORIGIN)" }, 400);
  }
  const composio = createComposio(c.env);
  if (!composio) {
    return c.json({ error: "Composio is not configured" }, 503);
  }
  try {
    const session = await resolveAgentSession(c.env, composio, c.req.param("agentId"));
    const request = await session.authorize(toolkit, { callbackUrl });
    return c.json({ redirectUrl: request.redirectUrl, connectedAccountId: request.id });
  } catch (err) {
    const status = composioClientErrorStatus(err);
    if (!status) throw err;
    return c.json({ error: (err as Error).message }, status);
  }
});

// Which onboarding toolkits the agent has connected (live from Composio), so the connect
// step survives the OAuth round trip. 503 when Composio isn't configured.
app.get("/api/agents/:agentId/composio/toolkits", async (c) => {
  const composio = createComposio(c.env);
  if (!composio) {
    return c.json({ error: "Composio is not configured" }, 503);
  }
  try {
    const session = await resolveAgentSession(c.env, composio, c.req.param("agentId"));
    const page = await session.toolkits({ toolkits: [...ONBOARDING_TOOLKITS], limit: ONBOARDING_TOOLKITS.length });
    return c.json({ connected: connectedToolkitSlugs(page.items) });
  } catch (err) {
    const status = composioClientErrorStatus(err);
    if (!status) throw err;
    return c.json({ error: (err as Error).message }, status);
  }
});

const ComposioTriggerSchema = z.object({
  triggerSlug: z.string().min(1),
  triggerConfig: z.record(z.string(), z.unknown()).optional(),
});

app.post("/api/agents/:agentId/composio/triggers", async (c) => {
  const parsed = ComposioTriggerSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: z.flattenError(parsed.error) }, 400);
  }
  const composio = createComposio(c.env);
  if (!composio) {
    return c.json({ error: "Composio is not configured" }, 503);
  }
  const agentId = c.req.param("agentId");
  const organizationId = c.get("organizationId")!; // agent-scoped middleware rejects null
  const { triggerSlug, triggerConfig } = parsed.data;
  let triggerId: string;
  try {
    ({ triggerId } = await composio.triggers.create(agentId, triggerSlug, { triggerConfig }));
  } catch (err) {
    const status = composioClientErrorStatus(err);
    if (!status) throw err;
    return c.json({ error: (err as Error).message }, status);
  }
  const [row] = await withDb(c.env, (db) =>
    db
      .insert(schema.triggerSubscriptions)
      .values({
        id: crypto.randomUUID(),
        organizationId,
        targetAgentId: agentId,
        externalTriggerId: triggerId,
        triggerType: triggerSlug,
        filterConfig: triggerConfig ?? null,
      })
      // Composio upserts trigger instances, so re-creating one returns the same triggerId.
      .onConflictDoUpdate({
        target: schema.triggerSubscriptions.externalTriggerId,
        set: { enabled: true, filterConfig: triggerConfig ?? null },
      })
      .returning({ id: schema.triggerSubscriptions.id }),
  );
  return c.json({ id: row!.id, triggerId }, 201);
});

// Composio inbound trigger webhooks (signed; routed only via trigger_subscriptions)
const COMPOSIO_WEBHOOK_MAX_BYTES = 1024 * 1024;

app.post("/api/composio/webhooks", async (c) => {
  const composio = createComposio(c.env);
  if (!composio) {
    return c.json({ error: "Composio is not configured" }, 503);
  }
  if (!c.env.COMPOSIO_WEBHOOK_SECRET) {
    return c.json({ error: "Invalid webhook signature" }, 401);
  }
  let event: IncomingTriggerPayload;
  try {
    ({ payload: event } = await composio.triggers.parse(c.req.raw, {
      verifySecret: c.env.COMPOSIO_WEBHOOK_SECRET,
      maxBodyBytes: COMPOSIO_WEBHOOK_MAX_BYTES,
    }));
  } catch (err) {
    // Size/JSON/shape errors -> 400; anything else (headers, signature, stale timestamp) fails closed.
    return err instanceof ComposioWebhookPayloadError
      ? c.json({ error: "Invalid webhook payload" }, 400)
      : c.json({ error: "Invalid webhook signature" }, 401);
  }

  const subscription = await withDb(c.env, async (db) => {
    const sub = await db.query.triggerSubscriptions.findFirst({
      columns: { organizationId: true, targetAgentId: true, routineId: true },
      where: (t, { and, eq, or }) =>
        and(
          eq(t.enabled, true),
          or(eq(t.externalTriggerId, event.metadata.id), eq(t.externalTriggerId, event.metadata.uuid)),
        ),
    });
    if (!sub) return undefined;
    const agent = await db.query.agents.findFirst({
      columns: { organizationId: true },
      where: (a, { eq }) => eq(a.id, sub.targetAgentId),
    });
    return agent?.organizationId === sub.organizationId ? sub : undefined;
  });
  if (!subscription) {
    return c.json({ accepted: false }, 202);
  }

  // parse() with verifySecret guarantees the webhook-id header is present.
  await c.env.TRIGGERS_QUEUE.send(
    buildTriggerQueueMessage(subscription, event, c.req.header("webhook-id")!),
  );
  return c.json({ accepted: true }, 202);
});

// Composio MCP proxy for local daemons: the project API key (session.mcp.headers) is added
// here and never reaches daemons or agent VMs. Outside /api, so daemon-token auth only.
// Every tools/call passes the approval gate (agents.approval_policy) before it is forwarded.
const composioMcpCache = new Map<string, { url: string; headers: Record<string, string> }>();
const COMPOSIO_MCP_CACHE_MAX = 500;
const MCP_MAX_BODY_BYTES = 4 * 1024 * 1024;
const MCP_FORWARD_HEADERS = ["content-type", "accept", "mcp-session-id", "mcp-protocol-version", "last-event-id"];

app.all(
  "/mcp/composio/:agentId",
  bodyLimit({
    maxSize: MCP_MAX_BODY_BYTES,
    onError: (c) => c.json({ error: "Payload too large" }, 413),
  }),
  async (c) => {
  const agentId = c.req.param("agentId");
  const token = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  const agentOrgId = await getAgentOrgId(c.env, agentId);
  if (!agentOrgId || !(await isValidDaemonToken(c.env, token, agentOrgId))) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  const composio = createComposio(c.env);
  if (!composio) {
    return c.json({ error: "Composio is not configured" }, 503);
  }

  const method = c.req.method;
  const body = method === "GET" || method === "HEAD" ? undefined : await c.req.arrayBuffer();
  const held = await checkMcpRequest(c.env, composio, { organizationId: agentOrgId, agentId }, body);
  if (held) return c.json(held.response, held.status);
  const send = async (forceNew: boolean) => {
    let mcp = forceNew ? undefined : composioMcpCache.get(agentId);
    if (!mcp) {
      const session = await resolveAgentSession(c.env, composio, agentId, forceNew);
      mcp = { url: session.mcp.url, headers: session.mcp.headers ?? {} };
      composioMcpCache.set(agentId, mcp);
      // Map iterates in insertion order, so the first key is the oldest.
      if (composioMcpCache.size > COMPOSIO_MCP_CACHE_MAX) {
        composioMcpCache.delete(composioMcpCache.keys().next().value!);
      }
    }
    const headers = new Headers(mcp.headers);
    for (const name of MCP_FORWARD_HEADERS) {
      const value = c.req.header(name);
      if (value) headers.set(name, value);
    }
    return fetch(mcp.url, { method, headers, body });
  };

  let upstream = await send(false);
  // 404 on a request with mcp-session-id is MCP's "re-initialize" signal: pass it through.
  // Otherwise it means the stored Composio session is gone: replace it and retry once.
  if (upstream.status === 404 && !c.req.header("mcp-session-id")) {
    composioMcpCache.delete(agentId);
    upstream = await send(true);
  }
  const headers = new Headers(upstream.headers);
  for (const name of ["content-encoding", "content-length", "set-cookie"]) headers.delete(name);
  return new Response(upstream.body, { status: upstream.status, headers });
  },
);

export { AgentActorDO, AgentRoutineWorkflow, AgentSandbox, AuthLimiterDO };

export default {
  fetch: app.fetch,

  async queue(
    batch: MessageBatch<TriggerQueueMessage>,
    env: Env,
  ): Promise<void> {
    for (const message of batch.messages) {
      const event = message.body;
      const actorId = env.AGENT_ACTOR.idFromName(event.targetAgentId);
      const stub = env.AGENT_ACTOR.get(actorId);
      // Producer key (e.g. composio_<webhook-id>) survives webhook retries; taskId derives from it.
      const idempotencyKey = event.idempotencyKey ?? `queue_${message.id}`;

      await stub.dispatchTask({
        type: "task.dispatch",
        taskId: `trig_${idempotencyKey}`,
        threadId: `trig_thread_${event.targetAgentId}`,
        agentId: event.targetAgentId,
        hopDepth: 0,
        idempotencyKey,
        prompt: `[Trigger ${event.source}:${event.eventType}]\n${JSON.stringify(event.payload, null, 2)}`,
        provider: "claude",
      });
      message.ack();
    }
  },
} satisfies ExportedHandler<Env, TriggerQueueMessage>;
