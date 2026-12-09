import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import {
  OfflinePolicySchema,
  TaskDispatchFrameSchema,
} from "@agent-mesh/shared";
import { createAuth } from "./auth.js";
import {
  buildComposioMcpRouterUrl,
  enqueueComposioTrigger,
  type ComposioTriggerPayload,
} from "./composio/index.js";
import { AgentActorDO } from "./durable-objects/agent-actor.js";
import type { Env, TriggerQueueMessage } from "./env.js";
import { createCloudMastra } from "./mastra/index.js";
import { AgentRoutineWorkflow } from "./workflows/agent-routine.js";

const app = new Hono<{ Bindings: Env }>();

app.use(
  "/api/*",
  cors({
    origin: (origin) => origin || "*",
    credentials: true,
  }),
);

app.get("/health", (c) =>
  c.json({
    ok: true,
    service: "agent-mesh-cloud",
    runtime: "cloudflare-workers",
    environment: c.env.ENVIRONMENT,
  }),
);

// Better Auth (Organizations, Teams, OIDC/SSO, WorkOS-ready)
app.on(["POST", "GET"], "/api/auth/*", (c) => {
  const auth = createAuth(c.env);
  return auth.handler(c.req.raw);
});

// Persistent Hibernatable WebSocket upgrade into per-agent Durable Object
app.get("/ws/agent/:agentId", async (c) => {
  const agentId = c.req.param("agentId");
  const token =
    c.req.header("Authorization")?.replace(/^Bearer\s+/i, "") ??
    c.req.query("token");

  if (
    c.env.DAEMON_DEVICE_TOKEN &&
    token !== c.env.DAEMON_DEVICE_TOKEN
  ) {
    return c.json({ error: "Unauthorized daemon token" }, 401);
  }

  const actorId = c.env.AGENT_ACTOR.idFromName(agentId);
  const stub = c.env.AGENT_ACTOR.get(actorId);
  return stub.fetch(c.req.raw);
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
  const parsed = TaskDispatchFrameSchema.safeParse({
    ...body,
    type: "task.dispatch",
    agentId,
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
  organizationId: z.string().default("org-default"),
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

  const instance = await c.env.AGENT_ROUTINE_WORKFLOW.create({
    params: parsed.data,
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
  const payload = (await c.req.json()) as ComposioTriggerPayload;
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
