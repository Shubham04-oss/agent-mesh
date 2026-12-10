import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { schema } from "@agent-mesh/db";
import { MAX_DELEGATION_HOP_DEPTH, OfflinePolicySchema } from "@agent-mesh/shared";
import { withDb } from "../auth.js";
import { requireMeshContext } from "./context.js";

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
            online: Boolean(status.online),
            offlineQueueDepth: status.offlineQueueDepth ?? 0,
          };
        } catch {
          return {
            id: agent.id,
            name: agent.name,
            kind: agent.kind,
            runtimeType: agent.runtimeType,
            defaultProvider: agent.defaultProvider,
            online: false,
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
    "Delegate a scoped task or question to another personal or team agent in the same organization. If its local daemon is offline, the task queues durably in its AgentActorDO inbox.",
  inputSchema: z.object({
    targetAgentId: z.string().min(1).describe("The target agent ID (e.g. agent-alice)"),
    prompt: z.string().min(1).describe("Clear, scoped instructions for the target agent"),
    provider: z.enum(["claude", "codex", "gemini", "mastra"]).optional(),
  }),
  outputSchema: z.object({
    ok: z.boolean(),
    taskId: z.string().optional(),
    delivered: z.boolean().optional(),
    queued: z.boolean().optional(),
    error: z.string().optional(),
  }),
  execute: async ({ targetAgentId, prompt, provider }, { requestContext }) => {
    const { env, organizationId, agentId, taskId, hopDepth } =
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
          columns: { id: true, organizationId: true, defaultProvider: true },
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
          memoryBoundary: matched.memoryBoundary,
        };
      }

      return {
        allowed: true as const,
        defaultProvider: target.defaultProvider,
        memoryBoundary: "work_only" as const,
      };
    });

    if (!check.allowed) {
      return { ok: false, error: check.error };
    }

    const childTaskId = `mesh_${crypto.randomUUID()}`;
    const stub = env.AGENT_ACTOR.get(env.AGENT_ACTOR.idFromName(targetAgentId));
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

export const meshCloudTools = {
  listOrgAgentsTool,
  dispatchToAgentTool,
  getThreadHistoryTool,
  triggerRoutineTool,
  requestHumanApprovalTool,
};
