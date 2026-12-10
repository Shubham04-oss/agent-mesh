import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { schema } from "@agent-mesh/db";
import { MAX_DELEGATION_HOP_DEPTH, OfflinePolicySchema } from "@agent-mesh/shared";
import { withDb } from "../auth.js";
import type { Env } from "../env.js";
import { requireMeshContext } from "./context.js";
import {
  agentHomePrefix,
  listAgentHomeFiles,
  normalizeAgentHomePath,
  readAgentHomeFile,
  writeAgentHomeFile,
} from "./home.js";

/**
 * Lists every agent, team, live daemon status, and peer grant inside the caller's organization.
 */
export const listOrgAgentsTool = createTool({
  id: "list-org-agents",
  description:
    "List all agents, human/hybrid/agentic teams, peer grants, and live online/offline daemon statuses in the current organization.",
  inputSchema: z.object({}),
  outputSchema: z.object({
    organizationId: z.string(),
    agents: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        kind: z.string(),
        runtimeType: z.string(),
        defaultProvider: z.string(),
        online: z.boolean(),
        offlineQueueDepth: z.number(),
      }),
    ),
    teams: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        kind: z.string(),
        orchestrationMode: z.string(),
      }),
    ),
  }),
  execute: async (_input, { requestContext }) => {
    const { env, organizationId } = requireMeshContext(requestContext);

    const { agentRows, teamRows } = await withDb(env, async (db) => {
      const [a, t] = await Promise.all([
        db.query.agents.findMany({
          where: (row, { eq }) => eq(row.organizationId, organizationId),
        }),
        db.query.team.findMany({
          where: (row, { eq }) => eq(row.organizationId, organizationId),
        }),
      ]);
      return { agentRows: a, teamRows: t };
    });

    const agentsWithStatus = await Promise.all(
      agentRows.map(async (agent) => {
        try {
          const stub = env.AGENT_ACTOR.get(env.AGENT_ACTOR.idFromName(agent.id));
          const res = await stub.fetch("https://agent-actor/status");
          const status = (await res.json()) as {
            online?: boolean;
            offlineQueueDepth?: number;
          };
          return {
            id: agent.id,
            name: agent.name,
            kind: agent.kind,
            runtimeType: agent.runtimeType,
            defaultProvider: agent.defaultProvider,
            online:
              agent.runtimeType === "cloudflare_mastra" || Boolean(status.online),
            offlineQueueDepth: status.offlineQueueDepth ?? 0,
          };
        } catch {
          return {
            id: agent.id,
            name: agent.name,
            kind: agent.kind,
            runtimeType: agent.runtimeType,
            defaultProvider: agent.defaultProvider,
            online: agent.runtimeType === "cloudflare_mastra",
            offlineQueueDepth: 0,
          };
        }
      }),
    );

    return {
      organizationId,
      agents: agentsWithStatus,
      teams: teamRows.map((t) => ({
        id: t.id,
        name: t.name,
        kind: t.kind,
        orchestrationMode: t.orchestrationMode,
      })),
    };
  },
});

/**
 * Dispatches a scoped task from this cloud Mastra agent to another agent in the same org.
 * Enforces org membership, `agent_grants` (for non-system agents), and `MAX_DELEGATION_HOP_DEPTH`.
 */
export const dispatchToAgentTool = createTool({
  id: "dispatch-to-agent",
  description:
    "Ask a scoped question or delegate work to another personal or team agent in the same organization. Web-based agents answer live immediately (respecting agent_grants, memory boundaries, and hop depth <= 5); connected local daemons receive live task dispatch.",
  inputSchema: z.object({
    targetAgentId: z.string().min(1).describe("The target agent ID (e.g. agent-bob)"),
    prompt: z.string().min(1).describe("Clear, scoped question or instructions for the target agent"),
    provider: z.enum(["claude", "codex", "gemini", "mastra"]).optional(),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    mode: z.enum(["live_reply", "daemon_dispatched", "queued_offline"]).optional(),
    taskId: z.string().optional(),
    threadId: z.string().optional(),
    delivered: z.boolean().optional(),
    queued: z.boolean().optional(),
    reply: z.string().optional(),
    error: z.string().optional(),
  }),
  execute: async ({ targetAgentId, prompt, provider }, { requestContext }) => {
    const { env, runPeerTurn, organizationId, agentId, taskId, userId, hopDepth } =
      requireMeshContext(requestContext);

    const nextHop = hopDepth + 1;
    if (nextHop > MAX_DELEGATION_HOP_DEPTH) {
      return {
        ok: false,
        error: `Delegation blocked: max hop depth (${MAX_DELEGATION_HOP_DEPTH}) exceeded.`,
      };
    }

    const check = await withDb(env, async (db) => {
      const [caller, target] = await Promise.all([
        db.query.agents.findFirst({
          columns: { id: true, organizationId: true, kind: true },
          where: (a, { eq }) => eq(a.id, agentId),
        }),
        db.query.agents.findFirst({
          columns: {
            id: true,
            organizationId: true,
            defaultProvider: true,
            runtimeType: true,
          },
          where: (a, { eq }) => eq(a.id, targetAgentId),
        }),
      ]);

      if (!target || target.organizationId !== organizationId) {
        return { allowed: false as const, error: "Target agent not found in organization." };
      }

      // System agents may coordinate within their own org; personal/specialist agents need a grant.
      if (caller?.kind !== "system" && agentId !== targetAgentId) {
        const grants = await db.query.agentGrants.findMany({
          columns: { scopes: true, memoryBoundary: true },
          where: (g, { and, eq }) =>
            and(
              eq(g.organizationId, organizationId),
              eq(g.subjectType, "agent"),
              eq(g.subjectId, agentId),
              eq(g.targetType, "agent"),
              eq(g.targetId, targetAgentId),
            ),
        });
        const matched = grants.find(
          (g) => g.scopes.includes("delegate") || g.scopes.includes("ask"),
        );
        if (!matched) {
          return {
            allowed: false as const,
            error: `No agent grant allows ${agentId} to dispatch to ${targetAgentId}.`,
          };
        }
        return {
          allowed: true as const,
          defaultProvider: target.defaultProvider,
          runtimeType: target.runtimeType,
          memoryBoundary: matched.memoryBoundary,
        };
      }

      return {
        allowed: true as const,
        defaultProvider: target.defaultProvider,
        runtimeType: target.runtimeType,
        memoryBoundary: "work_only" as const,
      };
    });

    if (!check.allowed) {
      return { ok: false, error: check.error };
    }

    const childTaskId = `mesh_${crypto.randomUUID()}`;
    const stub = env.AGENT_ACTOR.get(env.AGENT_ACTOR.idFromName(targetAgentId));

    // Web-first: if target is cloud/web Mastra (or no local daemon is connected), run target live and return its answer.
    let daemonOnline = false;
    if (check.runtimeType !== "cloudflare_mastra") {
      try {
        const statusRes = await stub.fetch("https://agent-actor/status");
        const status = (await statusRes.json()) as { online?: boolean };
        daemonOnline = Boolean(status.online);
      } catch {
        daemonOnline = false;
      }
    }

    if (runPeerTurn && (check.runtimeType === "cloudflare_mastra" || !daemonOnline)) {
      const peerThreadId = `peer_${[agentId, targetAgentId].sort().join("__")}`;
      const peerResult = await runPeerTurn({
        env,
        organizationId,
        agentId: targetAgentId,
        threadId: peerThreadId,
        prompt: `[Request from ${agentId} | memoryBoundary=${check.memoryBoundary}]\n${prompt}`,
        userId,
        taskId: childTaskId,
        hopDepth: nextHop,
        memoryBoundary: check.memoryBoundary,
        incomingRole: "peer_agent",
        senderAgentId: agentId,
      });

      return {
        ok: true,
        mode: "live_reply" as const,
        taskId: childTaskId,
        threadId: peerThreadId,
        delivered: true,
        queued: false,
        reply: peerResult.output,
      };
    }

    const result = await stub.dispatchTask({
      type: "task.dispatch",
      taskId: childTaskId,
      threadId: `mesh_thread_${childTaskId}`,
      agentId: targetAgentId,
      fromAgentId: agentId,
      parentTaskId: taskId,
      rootTaskId: taskId,
      hopDepth: nextHop,
      idempotencyKey: childTaskId,
      prompt: `[Delegated by ${agentId} | memoryBoundary=${check.memoryBoundary}]\n${prompt}`,
      provider: provider ?? check.defaultProvider,
      metadata: { memoryBoundary: check.memoryBoundary, delegatedBy: agentId },
    });

    return {
      ok: true,
      mode: result.delivered ? ("daemon_dispatched" as const) : ("queued_offline" as const),
      taskId: childTaskId,
      delivered: result.delivered,
      queued: result.queued,
    };
  },
});

/**
 * Reads recent hot chat messages from an agent's Durable Object SQLite thread.
 */
export const getThreadHistoryTool = createTool({
  id: "get-thread-history",
  description:
    "Inspect recent chat messages and tool activity from an agent thread in the current organization.",
  inputSchema: z.object({
    agentId: z.string().min(1),
    threadId: z.string().min(1),
    limit: z.number().int().min(1).max(50).default(20),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    messages: z
      .array(
        z.object({
          role: z.string(),
          kind: z.string(),
          content: z.string(),
          createdAt: z.number(),
        }),
      )
      .optional(),
    error: z.string().optional(),
  }),
  execute: async ({ agentId: targetAgentId, threadId, limit }, { requestContext }) => {
    const { env, organizationId } = requireMeshContext(requestContext);

    const belongs = await withDb(env, async (db) => {
      const row = await db.query.agents.findFirst({
        columns: { organizationId: true },
        where: (a, { eq }) => eq(a.id, targetAgentId),
      });
      return row?.organizationId === organizationId;
    });

    if (!belongs) {
      return { ok: false, error: "Agent not found in organization." };
    }

    const stub = env.AGENT_ACTOR.get(env.AGENT_ACTOR.idFromName(targetAgentId));
    const res = await stub.fetch(
      `https://agent-actor/threads/${encodeURIComponent(threadId)}/messages?limit=${limit}`,
    );
    const data = (await res.json()) as {
      messages: Array<{
        role: string;
        kind: string;
        content: string;
        createdAt: number;
      }>;
    };

    return {
      ok: true,
      messages: data.messages.slice(-limit),
    };
  },
});

/**
 * Triggers a durable Cloudflare Workflow routine for an agent in the same org.
 */
export const triggerRoutineTool = createTool({
  id: "trigger-routine",
  description:
    "Start a durable Cloudflare Workflow routine for an agent in the current organization.",
  inputSchema: z.object({
    routineId: z.string().min(1),
    targetAgentId: z.string().min(1),
    prompt: z.string().min(1),
    offlinePolicy: OfflinePolicySchema.default("queue_for_local"),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    workflowInstanceId: z.string().optional(),
    error: z.string().optional(),
  }),
  execute: async (
    { routineId, targetAgentId, prompt, offlinePolicy },
    { requestContext },
  ) => {
    const { env, organizationId } = requireMeshContext(requestContext);

    const belongs = await withDb(env, async (db) => {
      const row = await db.query.agents.findFirst({
        columns: { organizationId: true },
        where: (a, { eq }) => eq(a.id, targetAgentId),
      });
      return row?.organizationId === organizationId;
    });

    if (!belongs) {
      return { ok: false, error: "Target agent not found in organization." };
    }

    const instance = await env.AGENT_ROUTINE_WORKFLOW.create({
      params: {
        routineId,
        organizationId,
        agentId: targetAgentId,
        prompt,
        offlinePolicy,
        provider: "claude",
      },
    });

    return { ok: true, workflowInstanceId: instance.id };
  },
});

/**
 * Creates a durable pending human approval in Postgres + audit log and notifies UI WebSockets.
 */
export const requestHumanApprovalTool = createTool({
  id: "request-human-approval",
  description:
    "Pause an irreversible or sensitive external action and create a pending human approval request in the organization's approval inbox.",
  inputSchema: z.object({
    action: z.string().min(1).describe("Short imperative summary of the action"),
    reason: z.string().min(1).describe("Why human sign-off is needed"),
    payload: z.record(z.string(), z.unknown()).optional(),
  }),
  outputSchema: z.object({
    approvalId: z.string(),
    status: z.literal("pending"),
  }),
  execute: async ({ action, reason, payload }, { requestContext }) => {
    const { env, organizationId, agentId, threadId, taskId } =
      requireMeshContext(requestContext);

    const approvalId = `appr_${crypto.randomUUID()}`;

    await withDb(env, async (db) => {
      // Ensure lightweight thread + task ledger rows exist so FK constraints hold cleanly.
      await db
        .insert(schema.threads)
        .values({
          id: threadId,
          organizationId,
          agentId,
          title: action.slice(0, 80),
          doKey: agentId,
          lastMessagePreview: reason.slice(0, 140),
        })
        .onConflictDoNothing();

      await db
        .insert(schema.tasks)
        .values({
          id: taskId,
          organizationId,
          threadId,
          targetAgentId: agentId,
          status: "waiting_for_approval",
          prompt: action,
        })
        .onConflictDoNothing();

      await db.insert(schema.approvals).values({
        id: approvalId,
        organizationId,
        taskId,
        agentId,
        action,
        reason,
        payload: payload ?? null,
        status: "pending",
      });

      await db.insert(schema.auditLogs).values({
        id: `aud_${crypto.randomUUID()}`,
        organizationId,
        actorAgentId: agentId,
        action: "approval.requested",
        resourceType: "approval",
        resourceId: approvalId,
        metadata: { taskId, action, reason },
      });
    });

    const stub = env.AGENT_ACTOR.get(env.AGENT_ACTOR.idFromName(agentId));
    await stub.notifyApprovalRequest({
      type: "approval.request",
      approvalId,
      taskId,
      agentId,
      action,
      reason,
      payload,
    });

    return { approvalId, status: "pending" as const };
  },
});

/**
 * Lists files inside this agent's persistent R2 home (`AGENT.md`, `MEMORY.md`, `workspace/*`, `skills/*`).
 */
export const listHomeFilesTool = createTool({
  id: "list-home-files",
  description:
    "List files in your persistent cloud home (AGENT.md, MEMORY.md, workspace notes, and skills).",
  inputSchema: z.object({}),
  outputSchema: z.object({
    agentId: z.string(),
    files: z.array(
      z.object({
        path: z.string(),
        size: z.number(),
        uploaded: z.string().optional(),
      }),
    ),
  }),
  execute: async (_input, { requestContext }) => {
    const { env, agentId, memoryBoundary } = requireMeshContext(requestContext);
    const files = await listAgentHomeFiles(env, agentId, memoryBoundary);
    return { agentId, files };
  },
});

/**
 * Reads a file from this agent's persistent R2 home while honoring memoryBoundary.
 */
export const readHomeFileTool = createTool({
  id: "read-home-file",
  description:
    "Read a file from your persistent cloud home (e.g. MEMORY.md, AGENT.md, workspace/notes.md).",
  inputSchema: z.object({
    path: z.string().min(1).describe("Relative path inside your home (e.g. MEMORY.md)"),
  }),
  outputSchema: z.object({
    found: z.boolean(),
    path: z.string(),
    content: z.string().optional(),
    error: z.string().optional(),
  }),
  execute: async ({ path }, { requestContext }) => {
    const { env, agentId, memoryBoundary } = requireMeshContext(requestContext);
    try {
      return await readAgentHomeFile(env, agentId, path, memoryBoundary);
    } catch (err) {
      return {
        found: false,
        path,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },
});

/**
 * Creates or updates a file in this agent's persistent R2 home (owner turns only; blocked on incoming peer calls).
 */
export const writeHomeFileTool = createTool({
  id: "write-home-file",
  description:
    "Create or update a file in your persistent cloud home (e.g. update MEMORY.md with user preferences or save workspace/plan.md). Only allowed on direct owner turns.",
  inputSchema: z.object({
    path: z.string().min(1).describe("Relative path (e.g. MEMORY.md or workspace/notes.md)"),
    content: z.string().describe("Full Markdown or text content to save"),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    path: z.string(),
    bytes: z.number().optional(),
    error: z.string().optional(),
  }),
  execute: async ({ path, content }, { requestContext }) => {
    const { env, agentId, hopDepth } = requireMeshContext(requestContext);
    try {
      return await writeAgentHomeFile(env, agentId, path, content, hopDepth);
    } catch (err) {
      return {
        ok: false,
        path,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },
});

const notConfigured = (what: string) => ({ ok: false, error: `${what} is not configured` });
const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

const SANDBOX_OWNER_ONLY =
  "Sandbox denied: only the agent's owner can use its sandbox (incoming teammate requests cannot).";

/**
 * Runs a shell command inside this agent's own sandbox container (owner turns only).
 */
export const sandboxExecTool = createTool({
  id: "sandbox-exec",
  description:
    "Run a bash command in your private Linux sandbox (Debian with Node.js 24, cwd /workspace, no internet). Use it when you need Linux tools or files that persist across calls; for a quick calculation prefer runCodeTool. Files are kept while you keep working (about 10 minutes idle). Output is capped at 16 KB.",
  inputSchema: z.object({
    command: z.string().min(1).max(4000).describe("Shell command, run with `sh -c`"),
    timeoutSeconds: z.number().int().min(1).max(60).default(30),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    exitCode: z.number().nullable().optional(),
    output: z.string().optional(),
    truncated: z.boolean().optional(),
    timedOut: z.boolean().optional(),
    error: z.string().optional(),
  }),
  execute: async ({ command, timeoutSeconds }, { requestContext }) => {
    const { env, agentId, hopDepth } = requireMeshContext(requestContext);
    if (hopDepth > 0) return { ok: false, error: SANDBOX_OWNER_ONLY };
    if (!env.AGENT_SANDBOX) return notConfigured("Sandbox (AGENT_SANDBOX)");
    try {
      const result = await env.AGENT_SANDBOX.getByName(agentId).exec(command, timeoutSeconds * 1000);
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  },
});

/**
 * Reads a file from /workspace in this agent's sandbox (owner turns only).
 */
export const sandboxReadFileTool = createTool({
  id: "sandbox-read-file",
  description: "Read a text file from /workspace in your private Linux sandbox (first 16 KB).",
  inputSchema: z.object({
    path: z.string().min(1).describe("Path relative to /workspace (e.g. out/result.csv)"),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    path: z.string().optional(),
    content: z.string().optional(),
    truncated: z.boolean().optional(),
    error: z.string().optional(),
  }),
  execute: async ({ path }, { requestContext }) => {
    const { env, agentId, hopDepth } = requireMeshContext(requestContext);
    if (hopDepth > 0) return { ok: false, error: SANDBOX_OWNER_ONLY };
    if (!env.AGENT_SANDBOX) return notConfigured("Sandbox (AGENT_SANDBOX)");
    try {
      const safePath = normalizeAgentHomePath(path);
      const result = await env.AGENT_SANDBOX.getByName(agentId).readFile(safePath);
      return { ok: true, path: safePath, ...result };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  },
});

/**
 * Writes a file into /workspace in this agent's sandbox (owner turns only).
 */
export const sandboxWriteFileTool = createTool({
  id: "sandbox-write-file",
  description: "Create or overwrite a text file under /workspace in your private Linux sandbox (max 256 KB).",
  inputSchema: z.object({
    path: z.string().min(1).describe("Path relative to /workspace (e.g. main.py)"),
    content: z.string().max(256 * 1024),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    path: z.string().optional(),
    error: z.string().optional(),
  }),
  execute: async ({ path, content }, { requestContext }) => {
    const { env, agentId, hopDepth } = requireMeshContext(requestContext);
    if (hopDepth > 0) return { ok: false, error: SANDBOX_OWNER_ONLY };
    if (!env.AGENT_SANDBOX) return notConfigured("Sandbox (AGENT_SANDBOX)");
    try {
      const safePath = normalizeAgentHomePath(path);
      await env.AGENT_SANDBOX.getByName(agentId).writeFile(safePath, content);
      return { ok: true, path: safePath };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  },
});

const RUN_CODE_TIMEOUT_MS = 10_000;
const RUN_CODE_CPU_MS = 1_000;
const RUN_CODE_MAX_OUTPUT_CHARS = 16 * 1024;

/**
 * Runs model-written JavaScript in a fresh Dynamic Worker: no env, no bindings, no network (owner turns only).
 */
export const runCodeTool = createTool({
  id: "run-code",
  description:
    "Run JavaScript in an isolated sandbox with no network access and return its result. The code is the body of an async function: use `return` for the value you need; console.log output is captured. Best for calculations, parsing, and transforming data you pass in. Nothing persists between runs.",
  inputSchema: z.object({
    code: z.string().min(1).max(64 * 1024).describe("Body of an async JavaScript function"),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    result: z.string().optional(),
    logs: z.array(z.string()).optional(),
    truncated: z.boolean().optional(),
    error: z.string().optional(),
  }),
  execute: async ({ code }, { requestContext }) => {
    const { env, hopDepth } = requireMeshContext(requestContext);
    if (hopDepth > 0) return { ok: false, error: SANDBOX_OWNER_ONLY };
    if (!env.LOADER) return notConfigured("Code runner (LOADER)");

    const worker = env.LOADER.load({
      compatibilityDate: "2026-12-01",
      mainModule: "code.js",
      modules: {
        "code.js": [
          'import { WorkerEntrypoint } from "cloudflare:workers";',
          "const format = (v) => (typeof v === 'string' ? v : JSON.stringify(v));",
          "export class Code extends WorkerEntrypoint {",
          "  async run() {",
          "    const logs = [];",
          "    const console = { log: (...v) => logs.push(v.map(format).join(' ')) };",
          "    const result = await (async () => {",
          code,
          "    })();",
          "    return { result: result === undefined ? undefined : format(result), logs };",
          "  }",
          "}",
        ].join("\n"),
      },
      // No `env`: the code cannot reach any binding or secret. `null` makes fetch()/connect() throw.
      globalOutbound: null,
      limits: { cpuMs: RUN_CODE_CPU_MS },
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const entry = worker.getEntrypoint("Code") as unknown as {
        run(): Promise<{ result?: string; logs: string[] }>;
      };
      const out = await Promise.race([
        entry.run(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Code did not finish within ${RUN_CODE_TIMEOUT_MS / 1000}s`)),
            RUN_CODE_TIMEOUT_MS,
          );
        }),
      ]);
      const result = out.result ?? "";
      const logs = out.logs.join("\n");
      return {
        ok: true,
        result: result.slice(0, RUN_CODE_MAX_OUTPUT_CHARS),
        logs: logs ? logs.slice(0, RUN_CODE_MAX_OUTPUT_CHARS).split("\n") : [],
        truncated: result.length > RUN_CODE_MAX_OUTPUT_CHARS || logs.length > RUN_CODE_MAX_OUTPUT_CHARS,
      };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    } finally {
      clearTimeout(timer);
    }
  },
});

/** Workers AI embedding model; the Vectorize index must be created with the same dimensions. */
export const MEMORY_EMBEDDING_MODEL = "@cf/qwen/qwen3-embedding-0.6b";
export const MEMORY_EMBEDDING_DIMENSIONS = 1024;

async function embed(
  env: Pick<Env, "AI" | "CF_AI_GATEWAY_ID">,
  input: { documents: string[] } | { queries: string[] },
): Promise<number[]> {
  const gatewayId = env.CF_AI_GATEWAY_ID?.trim();
  if (!gatewayId) {
    throw new Error("Cloudflare AI Gateway is mandatory: set CF_AI_GATEWAY_ID (e.g. 'mandate')");
  }
  const out = await env.AI!.run(MEMORY_EMBEDDING_MODEL, input, { gateway: { id: gatewayId } });
  const vector = out.data?.[0];
  if (!vector || vector.length !== MEMORY_EMBEDDING_DIMENSIONS) {
    throw new Error("Embedding model returned an unexpected vector");
  }
  return vector;
}

/**
 * Stores a fact in this agent's vector memory (Vectorize namespace = agentId; owner turns only).
 */
export const rememberTool = createTool({
  id: "remember",
  description:
    "Save a durable fact, preference, or note to your long-term semantic memory so you can recall it later by meaning. Only allowed on direct owner turns.",
  inputSchema: z.object({
    text: z.string().min(1).max(2000).describe("A self-contained fact or note"),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    id: z.string().optional(),
    error: z.string().optional(),
  }),
  execute: async ({ text }, { requestContext }) => {
    const { env, organizationId, agentId, hopDepth } = requireMeshContext(requestContext);
    if (hopDepth > 0) {
      return {
        ok: false,
        error: "Remember denied: incoming peer requests cannot modify this agent's memory.",
      };
    }
    if (!env.AI) return notConfigured("Workers AI (AI)");
    if (!env.MEMORY_INDEX) return notConfigured("Vector memory (MEMORY_INDEX)");
    try {
      const values = await embed(env, { documents: [text] });
      const id = `mem_${crypto.randomUUID()}`;
      await env.MEMORY_INDEX.upsert([
        {
          id,
          values,
          namespace: agentId,
          metadata: { organizationId, agentId, text, createdAt: Date.now() },
        },
      ]);
      return { ok: true, id };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  },
});

/**
 * Semantic search over this agent's own vector memory (blocked under memoryBoundary "none").
 */
export const recallTool = createTool({
  id: "recall",
  description:
    "Search your long-term semantic memory for facts and notes related to a question.",
  inputSchema: z.object({
    query: z.string().min(1).max(1000),
    topK: z.number().int().min(1).max(10).default(5),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    memories: z
      .array(z.object({ id: z.string(), text: z.string(), score: z.number() }))
      .optional(),
    error: z.string().optional(),
  }),
  execute: async ({ query, topK }, { requestContext }) => {
    const { env, organizationId, agentId, memoryBoundary } = requireMeshContext(requestContext);
    if (memoryBoundary === "none") {
      return { ok: false, error: "Access denied: memoryBoundary='none' blocks recalling memory." };
    }
    if (!env.AI) return notConfigured("Workers AI (AI)");
    if (!env.MEMORY_INDEX) return notConfigured("Vector memory (MEMORY_INDEX)");
    try {
      const vector = await embed(env, { queries: [query] });
      const result = await env.MEMORY_INDEX.query(vector, {
        topK,
        namespace: agentId,
        returnMetadata: "all",
      });
      const memories = result.matches
        // Defense in depth: the namespace already scopes to this agent.
        .filter(
          (m) => m.metadata?.agentId === agentId && m.metadata?.organizationId === organizationId,
        )
        .map((m) => ({ id: m.id, text: String(m.metadata?.text ?? ""), score: m.score }));
      return { ok: true, memories };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  },
});

/**
 * Searches this agent's own R2 home files through AI Search (always filtered to agents/<agentId>/home/).
 */
export const searchDocumentsTool = createTool({
  id: "search-documents",
  description:
    "Search the contents of your cloud home files (AGENT.md, MEMORY.md, workspace/*, skills/*) and get relevant snippets with file paths. Recently written files may take a while to be indexed.",
  inputSchema: z.object({
    query: z.string().min(1).max(1000),
    maxResults: z.number().int().min(1).max(10).default(5),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    results: z
      .array(z.object({ path: z.string(), snippet: z.string(), score: z.number() }))
      .optional(),
    error: z.string().optional(),
  }),
  execute: async ({ query, maxResults }, { requestContext }) => {
    const { env, agentId, memoryBoundary } = requireMeshContext(requestContext);
    if (memoryBoundary === "none") {
      return { ok: false, error: "Access denied: memoryBoundary='none' blocks searching home files." };
    }
    if (!env.HOME_SEARCH) return notConfigured("Document search (HOME_SEARCH)");
    const prefix = agentHomePrefix(agentId);
    const folder = prefix.slice(0, -1); // "agents/<id>/home"
    try {
      const response = await env.HOME_SEARCH.search({
        query,
        ai_search_options: {
          retrieval: {
            max_num_results: maxResults,
            // Every folder at or below agents/<id>/home ('0' is the character after '/').
            filters: { folder: { $gte: folder, $lt: `${folder}0` } },
          },
        },
      });
      const results = response.chunks
        // Defense in depth: never return another agent's files or the threads/ archives.
        .filter((c) => c.item.key.startsWith(prefix))
        .map((c) => ({
          path: c.item.key.slice(prefix.length),
          snippet: c.text.slice(0, 1000),
          score: c.score,
        }));
      return { ok: true, results };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  },
});

export const meshCloudTools = {
  listOrgAgentsTool,
  dispatchToAgentTool,
  getThreadHistoryTool,
  triggerRoutineTool,
  requestHumanApprovalTool,
  listHomeFilesTool,
  readHomeFileTool,
  writeHomeFileTool,
  runCodeTool,
  sandboxExecTool,
  sandboxReadFileTool,
  sandboxWriteFileTool,
  rememberTool,
  recallTool,
  searchDocumentsTool,
};
