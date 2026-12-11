import type { Composio } from "@composio/core";
import { z } from "zod";
import { schema } from "@agent-mesh/db";
import { withDb } from "./auth.js";
import { createComposio, resolveAgentSession } from "./composio/index.js";
import type { Env } from "./env.js";
import type { ApprovalPolicy } from "./mastra/index.js";

/**
 * Enforces `agents.approval_policy` on Composio tool calls from both paths that reach Composio:
 * the daemons' MCP proxy (`/mcp/composio/:agentId`) and the cloud agent's `composio` tool.
 */

export type ToolCallClass = "read" | "change" | "external";

const RANK: Record<ToolCallClass, number> = { read: 0, change: 1, external: 2 };
const higher = (a: ToolCallClass, b: ToolCallClass) => (RANK[a] >= RANK[b] ? a : b);
const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * Class from Composio's hint tags (docs.composio.dev/docs/governance/tool-hints). Composio assigns
 * them best effort, so anything that may create, delete or reach outside, and no hint at all, is external.
 */
export function classifyByHints(tags: readonly string[] | undefined): ToolCallClass {
  const has = (hint: string) => tags?.includes(hint) === true;
  if (has("createHint") || has("destructiveHint") || (has("openWorldHint") && !has("readOnlyHint"))) {
    return "external";
  }
  if (has("updateHint")) return "change";
  return has("readOnlyHint") ? "read" : "external";
}

/** Composio's tags for a tool slug, or undefined when they can't be fetched (the call is then external). */
export type HintLookup = (toolSlug: string) => Promise<readonly string[] | undefined>;

/**
 * Classifies one Composio call: a meta tool (`COMPOSIO_*`) by what it is asked to do, an app tool by its hints.
 * A `COMPOSIO_MULTI_EXECUTE_TOOL` call takes the highest class of the tools it runs.
 */
export async function classifyToolCall(
  toolSlug: string,
  args: Record<string, unknown>,
  hintsFor: HintLookup,
): Promise<ToolCallClass> {
  switch (toolSlug) {
    case "COMPOSIO_SEARCH_TOOLS":
    case "COMPOSIO_GET_TOOL_SCHEMAS":
    case "COMPOSIO_WAIT_FOR_CONNECTIONS":
      return "read";
    case "COMPOSIO_PROXY_EXECUTE":
      return args.method === "GET" || args.method === "HEAD" ? "read" : "external";
    case "COMPOSIO_MANAGE_CONNECTIONS":
      // list reads; add (an auth link) and rename edit this agent's own connections; remove deletes one.
      return highestOf(args.toolkits, (item) => {
        const action = asObject(item).action ?? "add";
        if (action === "list") return "read";
        return action === "add" || action === "rename" ? "change" : "external";
      });
    case "COMPOSIO_MULTI_EXECUTE_TOOL":
      return highestOf(args.tools, (item) => {
        const { tool_slug: slug, arguments: inner } = asObject(item);
        return typeof slug === "string" ? classifyToolCall(slug, asObject(inner), hintsFor) : "external";
      });
  }
  // The remote workbench and bash tools run code that can call any tool; other meta tools are unknown.
  if (toolSlug.startsWith("COMPOSIO_")) return "external";
  return classifyByHints(await hintsFor(toolSlug));
}

/** The highest class among a list argument's items; a missing or malformed list is external. */
async function highestOf(
  items: unknown,
  classify: (item: unknown) => ToolCallClass | Promise<ToolCallClass>,
): Promise<ToolCallClass> {
  if (!Array.isArray(items)) return "external";
  let cls: ToolCallClass = "read";
  for (const item of items) cls = higher(cls, await classify(item));
  return cls;
}

/** always: change and external calls wait. external_actions: external calls wait. never: nothing waits. */
export function requiresApproval(policy: ApprovalPolicy, cls: ToolCallClass): boolean {
  if (cls === "external") return policy !== "never";
  return cls === "change" && policy === "always";
}

// ponytail: per-isolate cache without a TTL, so a hint Composio changes applies after the isolate
// restarts. Move it to KV with a TTL if hints start changing under live tools.
const hintCache = new Map<string, readonly string[]>();
const HINT_CACHE_MAX = 1000;

export function composioHints(composio: Composio): HintLookup {
  return async (toolSlug) => {
    const cached = hintCache.get(toolSlug);
    if (cached) return cached;
    try {
      const tags = (await composio.tools.getRawComposioToolBySlug(toolSlug)).tags ?? [];
      hintCache.set(toolSlug, tags);
      if (hintCache.size > HINT_CACHE_MAX) hintCache.delete(hintCache.keys().next().value!);
      return tags;
    } catch {
      return undefined; // not cached: the lookup may fail only for now
    }
  };
}

/** The agent's current approval policy. Throws when the agent is gone, so no call runs ungated. */
export async function getApprovalPolicy(env: Env, agentId: string): Promise<ApprovalPolicy> {
  const row = await withDb(env, (db) =>
    db.query.agents.findFirst({
      columns: { approvalPolicy: true },
      where: (a, { eq }) => eq(a.id, agentId),
    }),
  );
  if (!row) throw new Error(`Agent ${agentId} not found`);
  return row.approvalPolicy;
}

export interface PendingApproval {
  approvalId: string;
  organizationId: string;
  agentId: string;
  threadId: string;
  taskId: string;
  action: string;
  reason: string;
  payload: Record<string, unknown> | null;
}

/** Inserts a pending approval with its thread/task ledger rows and an approval.requested audit row, then tells the UI. */
export async function createPendingApproval(env: Env, a: PendingApproval): Promise<void> {
  await withDb(env, async (db) => {
    // Ensure lightweight thread + task ledger rows exist so FK constraints hold cleanly.
    await db
      .insert(schema.threads)
      .values({
        id: a.threadId,
        organizationId: a.organizationId,
        agentId: a.agentId,
        title: a.action.slice(0, 80),
        doKey: a.agentId,
        lastMessagePreview: a.reason.slice(0, 140),
      })
      .onConflictDoNothing();

    await db
      .insert(schema.tasks)
      .values({
        id: a.taskId,
        organizationId: a.organizationId,
        threadId: a.threadId,
        targetAgentId: a.agentId,
        status: "waiting_for_approval",
        prompt: a.action,
      })
      .onConflictDoNothing();

    await db.insert(schema.approvals).values({
      id: a.approvalId,
      organizationId: a.organizationId,
      taskId: a.taskId,
      agentId: a.agentId,
      action: a.action,
      reason: a.reason,
      payload: a.payload,
      status: "pending",
    });

    await db.insert(schema.auditLogs).values({
      id: `aud_${crypto.randomUUID()}`,
      organizationId: a.organizationId,
      actorAgentId: a.agentId,
      action: "approval.requested",
      resourceType: "approval",
      resourceId: a.approvalId,
      metadata: { taskId: a.taskId, action: a.action, reason: a.reason },
    });
  });

  const stub = env.AGENT_ACTOR.get(env.AGENT_ACTOR.idFromName(a.agentId));
  await stub.notifyApprovalRequest({
    type: "approval.request",
    approvalId: a.approvalId,
    taskId: a.taskId,
    agentId: a.agentId,
    action: a.action,
    reason: a.reason,
    payload: a.payload ?? undefined,
  });
}

/**
 * Only approvals the gate creates carry this id prefix. The decide route replays a payload only
 * under it: `request-human-approval` payloads are written by the model and must never run.
 */
export const TOOL_APPROVAL_PREFIX = "appr_tool_";

/** The exact call a held approval stores; approving it replays this once. */
export const StoredToolCallSchema = z.object({
  kind: z.literal("composio_tool_call"),
  source: z.enum(["mcp", "cloud_agent"]),
  toolSlug: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()),
  toolClass: z.enum(["read", "change", "external"]),
  approvalPolicy: z.enum(["always", "external_actions", "never"]),
  idempotencyKey: z.string().min(1),
  threadId: z.string().min(1),
  taskId: z.string().min(1),
});
export type StoredToolCall = z.infer<typeof StoredToolCallSchema>;

export interface GateInput {
  organizationId: string;
  agentId: string;
  threadId: string;
  taskId: string;
  source: StoredToolCall["source"];
  policy: ApprovalPolicy;
  toolSlug: string;
  arguments: Record<string, unknown>;
}

export type GateResult =
  | { run: true; toolClass: ToolCallClass }
  | { run: false; toolClass: ToolCallClass; approvalId: string; message: string };

/** Classifies the call; when the policy holds it, stores it as a pending approval instead of running it. */
export async function gateToolCall(
  deps: { hintsFor: HintLookup; createApproval: (approval: PendingApproval) => Promise<void> },
  input: GateInput,
): Promise<GateResult> {
  const toolClass = await classifyToolCall(input.toolSlug, input.arguments, deps.hintsFor);
  if (!requiresApproval(input.policy, toolClass)) return { run: true, toolClass };

  const approvalId = `${TOOL_APPROVAL_PREFIX}${crypto.randomUUID()}`;
  const call: StoredToolCall = {
    kind: "composio_tool_call",
    source: input.source,
    toolSlug: input.toolSlug,
    arguments: input.arguments,
    toolClass,
    approvalPolicy: input.policy,
    idempotencyKey: `toolcall_${approvalId}`,
    threadId: input.threadId,
    taskId: input.taskId,
  };
  await deps.createApproval({
    approvalId,
    organizationId: input.organizationId,
    agentId: input.agentId,
    threadId: input.threadId,
    taskId: input.taskId,
    action: input.toolSlug,
    reason: `Approval policy "${input.policy}" holds ${toolClass} tool calls until a person approves them.`,
    payload: call,
  });
  return {
    run: false,
    toolClass,
    approvalId,
    message:
      `Not run: waiting for approval. ${input.toolSlug} is a ${toolClass} call, and this agent's approval policy ` +
      `(${input.policy}) needs a person to approve it. Approval ${approvalId} is in the approval inbox. ` +
      "If it is approved, the call runs once on its own, so do not call it again. If it is rejected, it does not run.",
  };
}

export type ToolCallOutcome =
  | { status: "rejected"; note?: string }
  | { status: "duplicate" }
  | {
      status: "completed" | "failed" | "blocked";
      data: Record<string, unknown>;
      error: string | null;
      logId?: string;
    };

interface ExecuteResult {
  resultType: "completed" | "failed" | "blocked";
  data: Record<string, unknown>;
  error: string | null;
  logId: string;
}

/** A rejected call never runs. An approved call runs only if its idempotencyKey is still unclaimed. */
export async function resolveToolApproval(
  deps: {
    claim: (idempotencyKey: string, taskId: string) => Promise<boolean>;
    execute: (toolSlug: string, args: Record<string, unknown>) => Promise<ExecuteResult>;
  },
  call: StoredToolCall,
  decision: "approved" | "rejected",
  note?: string,
): Promise<ToolCallOutcome> {
  if (decision === "rejected") return note ? { status: "rejected", note } : { status: "rejected" };
  if (!(await deps.claim(call.idempotencyKey, call.taskId))) return { status: "duplicate" };
  try {
    const res = await deps.execute(call.toolSlug, call.arguments);
    return { status: res.resultType, data: res.data, error: res.error, logId: res.logId };
  } catch (err) {
    // The key stays claimed: a call that may have reached Composio is never sent a second time.
    return { status: "failed", data: {}, error: err instanceof Error ? err.message : String(err) };
  }
}

const OUTCOME_PREVIEW_CHARS = 4000;

export function describeOutcome(approvalId: string, call: StoredToolCall, outcome: ToolCallOutcome): string {
  switch (outcome.status) {
    case "rejected":
      return `Approval ${approvalId} was rejected, so ${call.toolSlug} did not run.${outcome.note ? ` Note: ${outcome.note}` : ""}`;
    case "duplicate":
      return `Approval ${approvalId}: ${call.toolSlug} already ran for this approval and was not run again.`;
    default:
      return (
        `Approval ${approvalId} was approved and ${call.toolSlug} ran once (${outcome.status}).` +
        (outcome.error ? ` Error: ${outcome.error}` : "") +
        ` Result: ${JSON.stringify(outcome.data).slice(0, OUTCOME_PREVIEW_CHARS)}`
      );
  }
}

/**
 * After the decide route has moved an approval out of `pending`: replays a held tool call once on
 * approve, records the outcome in the agent's thread (the agent reads it there) and audits a replay.
 * Returns undefined for approvals that hold no tool call.
 */
export async function settleToolApproval(
  env: Env,
  approval: { id: string; organizationId: string; agentId: string; payload: unknown },
  decision: "approved" | "rejected",
  decidedByUserId: string,
  note?: string,
): Promise<ToolCallOutcome | undefined> {
  if (!approval.id.startsWith(TOOL_APPROVAL_PREFIX)) return undefined;
  const parsed = StoredToolCallSchema.safeParse(approval.payload);
  if (!parsed.success) return undefined;
  const call = parsed.data;

  const actor = env.AGENT_ACTOR.get(env.AGENT_ACTOR.idFromName(approval.agentId));
  const outcome = await resolveToolApproval(
    {
      claim: (key, taskId) => actor.claimIdempotencyKey(key, taskId),
      execute: async (toolSlug, args) => {
        const composio = createComposio(env);
        if (!composio) throw new Error("Composio is not configured");
        const session = await resolveAgentSession(env, composio, approval.agentId);
        return session.execute(toolSlug, args);
      },
    },
    call,
    decision,
    note,
  );

  await actor.recordCloudTurn({
    threadId: call.threadId,
    taskId: call.taskId,
    role: "system",
    senderAgentId: approval.agentId,
    kind: "text",
    content: describeOutcome(approval.id, call, outcome),
    toolName: call.toolSlug,
  });

  if (decision === "approved") {
    await withDb(env, (db) =>
      db.insert(schema.auditLogs).values({
        id: `aud_${crypto.randomUUID()}`,
        organizationId: approval.organizationId,
        actorUserId: decidedByUserId,
        action: "approval.replayed",
        resourceType: "approval",
        resourceId: approval.id,
        metadata: {
          toolSlug: call.toolSlug,
          toolClass: call.toolClass,
          idempotencyKey: call.idempotencyKey,
          status: outcome.status,
          logId: "logId" in outcome ? (outcome.logId ?? null) : null,
        },
      }),
    );
  }
  return outcome;
}

type JsonRpcId = string | number | null;
const jsonRpcError = (id: JsonRpcId, code: number, message: string) => ({
  jsonrpc: "2.0" as const,
  id,
  error: { code, message },
});
const isToolsCall = (m: unknown) => asObject(m).method === "tools/call";

/**
 * Checks an MCP request body before the proxy forwards it. Returns the JSON-RPC response to send
 * instead (a held or malformed `tools/call`), or null to forward. Every `tools/call` is logged in
 * the agent's DO SQLite thread `mcp_composio_<agentId>`.
 */
export async function checkMcpRequest(
  env: Env,
  composio: Composio,
  agent: { organizationId: string; agentId: string },
  body: ArrayBuffer | undefined,
): Promise<{ status: 200 | 400; response: Record<string, unknown> } | null> {
  if (!body?.byteLength) return null;
  let message: unknown;
  try {
    message = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return { status: 400, response: jsonRpcError(null, -32700, "Parse error") };
  }
  if (Array.isArray(message)) {
    // MCP 2025-06-18 dropped batching; a batched tools/call would skip the gate, so refuse it.
    return message.some(isToolsCall)
      ? { status: 400, response: jsonRpcError(null, -32600, "Batched tools/call is not supported") }
      : null;
  }
  if (!isToolsCall(message)) return null;

  const { id = null, params } = message as { id?: JsonRpcId; params?: unknown };
  const { name, arguments: rawArgs } = asObject(params);
  if (typeof name !== "string" || !name) {
    return { status: 400, response: jsonRpcError(id, -32602, "tools/call needs params.name") };
  }
  const args = asObject(rawArgs);
  const threadId = `mcp_composio_${agent.agentId}`;
  const taskId = `mcp_${crypto.randomUUID()}`;
  const gate = await gateToolCall(
    { hintsFor: composioHints(composio), createApproval: (a) => createPendingApproval(env, a) },
    {
      ...agent,
      threadId,
      taskId,
      source: "mcp",
      policy: await getApprovalPolicy(env, agent.agentId),
      toolSlug: name,
      arguments: args,
    },
  );

  await env.AGENT_ACTOR.get(env.AGENT_ACTOR.idFromName(agent.agentId)).recordCloudTurn({
    threadId,
    taskId,
    role: "tool",
    senderAgentId: agent.agentId,
    kind: "tool_call",
    content: JSON.stringify({
      arguments: args,
      toolClass: gate.toolClass,
      ...(gate.run ? {} : { approvalId: gate.approvalId }),
    }),
    toolName: name,
  });

  if (gate.run) return null;
  return {
    status: 200,
    response: {
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text: gate.message }], isError: true },
    },
  };
}
