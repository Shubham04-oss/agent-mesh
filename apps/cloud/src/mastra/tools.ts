import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { MAX_DELEGATION_HOP_DEPTH, OfflinePolicySchema } from "@agent-mesh/shared";
import { withDb } from "../auth.js";
import { createComposio, resolveAgentSession } from "../composio/index.js";
import type { Env } from "../env.js";
import {
  composioHints,
  createPendingApproval,
  gateToolCall,
  getApprovalPolicy,
} from "../tool-approvals.js";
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
    "Inspect recent chat messages and tool activity from one of your own threads (pass your own agent id).",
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
    const { env, organizationId, agentId } = requireMeshContext(requestContext);

    // Only this agent's own threads: another member's personal agent holds their private chats.
    // Reading a teammate's threads would need an agent_grants check (follow-up).
    if (targetAgentId !== agentId) {
      return { ok: false, error: "Access denied: you can only read your own threads." };
    }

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
    "Start one of your own durable Cloudflare Workflow routines (targetAgentId must be your own agent id).",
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
    const { env, organizationId, agentId, hopDepth } = requireMeshContext(requestContext);

    // A routine runs as its target agent at hopDepth 0, so a peer request or another agent's id
    // would escape memory boundaries. Cross-agent routines would need an agent_grants check (follow-up).
    if (hopDepth > 0) {
      return { ok: false, error: "Routine denied: teammate requests cannot start routines." };
    }
    if (targetAgentId !== agentId) {
      return { ok: false, error: "Routine denied: you can only start your own routines." };
    }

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

    // Never TOOL_APPROVAL_PREFIX: this payload is model-written, so approving it must not replay anything.
    const approvalId = `appr_${crypto.randomUUID()}`;
    await createPendingApproval(env, {
      approvalId,
      organizationId,
      agentId,
      threadId,
      taskId,
      action,
      reason,
      payload: payload ?? null,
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
  "Sandbox denied: only the agent's owner, chatting with it directly, can use its sandbox (not teammates, routines, or triggers).";

/** Peers may read memory/home-file search results only under an explicit `team_shared` grant. */
function memoryReadDenied(hopDepth: number, memoryBoundary: string, what: string): string | null {
  if (memoryBoundary === "none") return `Access denied: memoryBoundary='none' blocks ${what}.`;
  if (hopDepth > 0 && memoryBoundary !== "team_shared") {
    return `Access denied: teammate requests need memoryBoundary='team_shared' for ${what}.`;
  }
  return null;
}

/**
 * Runs a shell command inside this agent's own sandbox container (owner turns only).
 */
export const sandboxExecTool = createTool({
  id: "sandbox-exec",
  description:
    "Run a bash command in your private Linux sandbox (Debian with Node.js 24, cwd /workspace, no internet). Use it when you need Linux tools or files that persist across calls (read files with `cat`); for a quick calculation prefer runCodeTool. Files are kept while you keep working (about 10 minutes idle); background processes that keep its output open are stopped when it returns. Output is capped at 16 KB.",
  inputSchema: z.object({
    command: z.string().min(1).max(4000).describe("Shell command, run with `bash -c`"),
    timeoutSeconds: z.number().int().min(1).max(60).default(30),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    exitCode: z.number().nullable().optional(),
    output: z.string().optional(),
    truncated: z.boolean().optional(),
    timedOut: z.boolean().optional(),
    stoppedBackgroundProcesses: z.boolean().optional(),
    error: z.string().optional(),
  }),
  execute: async ({ command, timeoutSeconds }, { requestContext }) => {
    const { env, agentId, isOwnerTurn } = requireMeshContext(requestContext);
    if (!isOwnerTurn) return { ok: false, error: SANDBOX_OWNER_ONLY };
    if (!env.AGENT_SANDBOX) return notConfigured("Sandbox (AGENT_SANDBOX)");
    try {
      const result = await env.AGENT_SANDBOX.getByName(agentId).exec(command, timeoutSeconds);
      return { ok: true, ...result };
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
    path: z.string().min(1).describe("Path relative to /workspace (e.g. main.js)"),
    content: z.string().max(256 * 1024),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    path: z.string().optional(),
    error: z.string().optional(),
  }),
  execute: async ({ path, content }, { requestContext }) => {
    const { env, agentId, isOwnerTurn } = requireMeshContext(requestContext);
    if (!isOwnerTurn) return { ok: false, error: SANDBOX_OWNER_ONLY };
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
    const { env, isOwnerTurn } = requireMeshContext(requestContext);
    if (!isOwnerTurn) return { ok: false, error: SANDBOX_OWNER_ONLY };
    if (!env.LOADER) return notConfigured("Code runner (LOADER)");

    const worker = env.LOADER.load({
      compatibilityDate: "2026-12-01",
      mainModule: "code.js",
      modules: {
        "code.js": [
          'import { WorkerEntrypoint } from "cloudflare:workers";',
          // Output is capped inside the isolate so a huge result never crosses RPC.
          `const MAX = ${RUN_CODE_MAX_OUTPUT_CHARS};`,
          "const format = (v) => { try { return typeof v === 'string' ? v : String(JSON.stringify(v)); } catch { return String(v); } };",
          "export class Code extends WorkerEntrypoint {",
          "  async run() {",
          "    const logs = []; let logChars = 0; let truncated = false;",
          "    const console = { log: (...v) => {",
          "      if (logChars >= MAX) { truncated = true; return; }",
          "      const line = v.map(format).join(' ').slice(0, MAX - logChars);",
          "      logChars += line.length; logs.push(line);",
          "    } };",
          "    const value = await (async () => {",
          code,
          "    })();",
          "    let result = value === undefined ? '' : format(value);",
          "    if (result.length > MAX) { result = result.slice(0, MAX); truncated = true; }",
          "    return { result, logs, truncated };",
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
        run(): Promise<{ result: string; logs: string[]; truncated: boolean }>;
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
      // Re-check the caps here too: the generated module is untrusted and can rewrite its wrapper.
      const result = String(out.result ?? "").slice(0, RUN_CODE_MAX_OUTPUT_CHARS);
      const logs = (Array.isArray(out.logs) ? out.logs : []).map(String);
      let budget = RUN_CODE_MAX_OUTPUT_CHARS;
      const keptLogs: string[] = [];
      for (const line of logs) {
        if (budget <= 0) break;
        keptLogs.push(line.slice(0, budget));
        budget -= line.length;
      }
      return {
        ok: true,
        result,
        logs: keptLogs,
        truncated: out.truncated === true || budget < 0 || keptLogs.length < logs.length || String(out.result ?? "").length > RUN_CODE_MAX_OUTPUT_CHARS,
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
 * Stores a fact in this agent's vector memory (tagged agentId/organizationId; direct owner turns only).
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
    const { env, organizationId, agentId, isOwnerTurn } = requireMeshContext(requestContext);
    if (!isOwnerTurn) {
      return {
        ok: false,
        error: "Remember denied: only the agent's owner, chatting with it directly, can add memories.",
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
          // Scoped by the `agentId` metadata index (namespaces are capped per index).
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
 * Semantic search over this agent's own vector memory (peers need memoryBoundary "team_shared").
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
    const { env, organizationId, agentId, hopDepth, memoryBoundary } =
      requireMeshContext(requestContext);
    const denied = memoryReadDenied(hopDepth, memoryBoundary, "recalling memory");
    if (denied) return { ok: false, error: denied };
    if (!env.AI) return notConfigured("Workers AI (AI)");
    if (!env.MEMORY_INDEX) return notConfigured("Vector memory (MEMORY_INDEX)");
    try {
      const vector = await embed(env, { queries: [query] });
      const result = await env.MEMORY_INDEX.query(vector, {
        topK,
        filter: { agentId },
        returnMetadata: "all",
      });
      const memories = result.matches
        // Defense in depth: the agentId filter already scopes to this agent.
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
    const { env, agentId, hopDepth, memoryBoundary } = requireMeshContext(requestContext);
    const denied = memoryReadDenied(hopDepth, memoryBoundary, "searching home files");
    if (denied) return { ok: false, error: denied };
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

/**
 * Runs one Composio tool (an app tool or a `COMPOSIO_*` meta tool) with this agent's connected apps.
 * Every call passes the approval gate first (agents.approval_policy); a held call does not run.
 */
export const composioTool = createTool({
  id: "composio",
  description:
    "Read and act in the apps connected to you (Gmail, Google Calendar, Slack, GitHub, Notion, Linear and more) through Composio. First call toolSlug COMPOSIO_SEARCH_TOOLS with arguments { queries: [{ use_case: \"...\" }] } to find tool slugs and their input schemas, then call a tool slug with exactly those arguments. If the result status is waiting_for_approval, the call has NOT run: tell the user it is waiting for their approval and do not call it again. Once approved, it runs once on its own.",
  inputSchema: z.object({
    toolSlug: z.string().min(1).describe("A Composio tool slug, e.g. COMPOSIO_SEARCH_TOOLS or GMAIL_FETCH_EMAILS"),
    arguments: z
      .record(z.string(), z.unknown())
      .default({})
      .describe("The tool's arguments, exactly as its input schema defines them"),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    status: z.enum(["completed", "failed", "blocked", "waiting_for_approval"]).optional(),
    approvalId: z.string().optional(),
    data: z.record(z.string(), z.unknown()).optional(),
    error: z.string().optional(),
  }),
  execute: async ({ toolSlug, arguments: args }, { requestContext }) => {
    const { env, organizationId, agentId, threadId, taskId, hopDepth } = requireMeshContext(requestContext);
    // The connected accounts are this agent's own (a personal agent's are its owner's mail, chat, ...).
    if (hopDepth > 0) {
      return { ok: false, error: "Composio denied: teammate requests cannot use this agent's connected apps." };
    }
    const composio = createComposio(env);
    if (!composio) return notConfigured("Composio (COMPOSIO_API_KEY)");
    try {
      const gate = await gateToolCall(
        { hintsFor: composioHints(composio), createApproval: (a) => createPendingApproval(env, a) },
        {
          organizationId,
          agentId,
          threadId,
          taskId,
          source: "cloud_agent",
          policy: await getApprovalPolicy(env, agentId),
          toolSlug,
          arguments: args,
        },
      );
      if (!gate.run) {
        return { ok: false, status: "waiting_for_approval" as const, approvalId: gate.approvalId, error: gate.message };
      }
      const session = await resolveAgentSession(env, composio, agentId);
      const result = await session.execute(toolSlug, args);
      return {
        ok: result.resultType === "completed",
        status: result.resultType,
        data: result.data,
        ...(result.error ? { error: result.error } : {}),
      };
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
  sandboxWriteFileTool,
  rememberTool,
  recallTool,
  searchDocumentsTool,
  composioTool,
};
