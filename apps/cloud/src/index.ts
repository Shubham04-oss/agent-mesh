import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import { schema } from "@agent-mesh/db";
import {
  OfflinePolicySchema,
  TaskDispatchFrameSchema,
} from "@agent-mesh/shared";
import { createAuth, withDb } from "./auth.js";
import {
  buildComposioMcpRouterUrl,
  enqueueComposioTrigger,
  verifyComposioWebhook,
  type ComposioTriggerPayload,
} from "./composio/index.js";
import { AgentActorDO } from "./durable-objects/agent-actor.js";
import type { Env, TriggerQueueMessage } from "./env.js";
import { createCloudMastra } from "./mastra/index.js";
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

async function getSessionContext(env: Env, headers: Headers) {
  const session = await withDb(env, (db) => createAuth(env, db).api.getSession({ headers }));
  if (!session) return undefined;
  return {
    userId: session.user.id,
    organizationId: session.session.activeOrganizationId ?? null,
  };
}

async function getSessionOrgId(env: Env, headers: Headers) {
  const ctx = await getSessionContext(env, headers);
  if (!ctx) return undefined;
  return ctx.organizationId;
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

// Every /api/* route except Better Auth and the signed Composio webhook needs a session.
app.use("/api/*", async (c, next) => {
  const path = c.req.path;
  if (path.startsWith("/api/auth/") || path === "/api/composio/webhooks") {
    return next();
  }
  const sessionCtx = await getSessionContext(c.env, c.req.raw.headers);
  if (sessionCtx === undefined) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  c.set("organizationId", sessionCtx.organizationId);
  c.set("userId", sessionCtx.userId);
  return next();
});

// Agent-scoped routes: the agent must belong to the session's active organization.
app.use("/api/agents/:agentId/*", async (c, next) => {
  const organizationId = c.get("organizationId");
  if (!organizationId) {
    return c.json({ error: "No active organization" }, 403);
  }
  if ((await getAgentOrgId(c.env, c.req.param("agentId"))) !== organizationId) {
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

// Better Auth (Organizations, Teams, OIDC/SSO, WorkOS-ready)
app.on(["POST", "GET"], "/api/auth/*", (c) =>
  withDb(c.env, (db) => createAuth(c.env, db).handler(c.req.raw)),
);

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
  } else if ((await getSessionOrgId(c.env, c.req.raw.headers)) === agentOrgId) {
    role = "ui";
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
  const body = await c.req.json();
  // API callers start a fresh root task; peer provenance is only set by AgentActorDO.
  const parsed = TaskDispatchFrameSchema.safeParse({
    ...body,
    type: "task.dispatch",
    agentId,
    fromAgentId: null,
    parentTaskId: undefined,
    hopDepth: 0,
    rootTaskId: body?.taskId,
  });

  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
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
    return c.json({ error: parsed.error.flatten() }, 400);
  }

  const organizationId = c.get("organizationId");
  if (!organizationId) {
    return c.json({ error: "No active organization" }, 403);
  }
  if ((await getAgentOrgId(c.env, parsed.data.agentId)) !== organizationId) {
    return c.json({ error: "Agent not found" }, 404);
  }

  const instance = await c.env.AGENT_ROUTINE_WORKFLOW.create({
    params: { ...parsed.data, organizationId },
  });

  return c.json({ workflowInstanceId: instance.id, status: "started" }, 202);
});

// Cloud System Agent (Mastra -> Cloudflare AI Gateway -> AWS Bedrock / GCP Vertex)
app.post("/api/system-agent/chat", async (c) => {
  const body = (await c.req.json()) as { prompt?: string };
  if (!body.prompt) {
    return c.json({ error: "prompt is required" }, 400);
  }

  const mastra = createCloudMastra(c.env);
  const agent = mastra.getAgent("systemTriageAgent");
  const response = await agent.generate(body.prompt);
  return c.json({ output: response.text });
});

// Composio External SaaS Tool Router URL + Inbound Webhook Triggers
app.get("/api/composio/:entityId/mcp-url", (c) => {
  const entityId = c.req.param("entityId");
  return c.json({ mcpUrl: buildComposioMcpRouterUrl(entityId) });
});

app.post("/api/composio/webhooks", async (c) => {
  const rawBody = await c.req.text();
  if (!(await verifyComposioWebhook(c.env.COMPOSIO_WEBHOOK_SECRET, c.req.raw.headers, rawBody))) {
    return c.json({ error: "Invalid webhook signature" }, 401);
  }
  let payload: ComposioTriggerPayload;
  try {
    payload = JSON.parse(rawBody) as ComposioTriggerPayload;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const queued = await enqueueComposioTrigger(c.env, payload);
  return c.json({ accepted: true, queued }, 202);
});

export { AgentActorDO, AgentRoutineWorkflow };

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

      await stub.dispatchTask({
        type: "task.dispatch",
        taskId: `trig_${event.receivedAt}_${message.id}`,
        threadId: `trig_thread_${event.targetAgentId}`,
        agentId: event.targetAgentId,
        hopDepth: 0,
        idempotencyKey: `queue_${message.id}`,
        prompt: `[Trigger ${event.source}:${event.eventType}]\n${JSON.stringify(event.payload, null, 2)}`,
        provider: "claude",
      });
      message.ack();
    }
  },
} satisfies ExportedHandler<Env, TriggerQueueMessage>;
