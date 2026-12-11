import type { RequestContext } from "@mastra/core/request-context";
import { schema } from "@agent-mesh/db";
import type { ChatMessageRecord } from "@agent-mesh/shared";
import { withDb } from "../auth.js";
import type { Env } from "../env.js";
import { createMeshRequestContext } from "./context.js";
import {
  ensureDefaultAgentHomeInR2,
  loadAgentHomeContextFromR2,
} from "./home.js";
import { createCloudMastra, DEFAULT_CLOUD_AGENT_MODEL, type ApprovalPolicy } from "./index.js";

export { loadAgentHomeContextFromR2 };

export type MastraStreamEvent =
  | { type: "meta"; taskId: string; threadId: string; agentId: string; model: string }
  | { type: "text"; delta: string }
  | { type: "tool_call"; toolName: string; args: unknown }
  | { type: "tool_result"; toolName: string; result: unknown }
  | {
      type: "done";
      taskId: string;
      threadId: string;
      output: string;
      usage: { inputTokens: number; outputTokens: number; cachedTokens: number };
    }
  | { type: "error"; message: string };

export interface RunMastraTurnInput {
  env: Env;
  organizationId: string;
  agentId: string;
  threadId: string;
  prompt: string;
  userId: string | null;
  taskId?: string;
  hopDepth?: number;
  memoryBoundary?: "none" | "work_only" | "team_shared";
  /** Only the chat route sets this, after its owner check. See MeshMastraContextMap.isOwnerTurn. */
  isOwnerTurn?: boolean;
  incomingRole?: "user" | "peer_agent";
  senderAgentId?: string | null;
  onEvent?: (event: MastraStreamEvent) => void | Promise<void>;
}

export type ConversationMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string };

/**
 * Converts recent DO SQLite `chat_messages` into clean multi-turn conversation messages for Mastra.
 */
export function toConversationHistory(
  rows: ChatMessageRecord[],
  maxMessages = 20,
): ConversationMessage[] {
  const out: ConversationMessage[] = [];
  for (const row of rows.slice(-maxMessages)) {
    if (row.kind !== "text" || !row.content.trim()) continue;
    if (row.role === "user" || row.role === "peer_agent") {
      out.push({
        role: "user",
        content:
          row.role === "peer_agent" && row.senderAgentId
            ? `[From teammate agent ${row.senderAgentId}]\n${row.content}`
            : row.content,
      });
    } else if (row.role === "assistant") {
      out.push({ role: "assistant", content: row.content });
    } else if (row.role === "system") {
      // e.g. the outcome of an approval decision on a tool call this agent made
      out.push({ role: "user", content: `[System notice]\n${row.content}` });
    }
  }
  return out;
}

/**
 * Executes a full multi-turn cloud Mastra agent turn:
 * 1. Loads prior thread turns from `AgentActorDO` SQLite + optional R2 `AGENT.md`/`MEMORY.md`
 * 2. Persists incoming user turn in `AgentActorDO` SQLite
 * 3. Streams Mastra `agent.stream()` through mandatory `mandate` Cloudflare AI Gateway
 * 4. Persists assistant output & tool calls in `AgentActorDO` SQLite
 * 5. Records token consumption into AWS Postgres `usage_events`
 */
export async function runMastraTurn(input: RunMastraTurnInput): Promise<{
  taskId: string;
  threadId: string;
  output: string;
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number };
}> {
  const taskId = input.taskId ?? `mastra_${crypto.randomUUID()}`;
  const memoryBoundary = input.memoryBoundary ?? "work_only";
  const modelId = input.env.CLOUD_AGENT_MODEL?.trim() || DEFAULT_CLOUD_AGENT_MODEL;
  const actor = input.env.AGENT_ACTOR.get(
    input.env.AGENT_ACTOR.idFromName(input.agentId),
  );

  // 1. Load hot thread history from DO SQLite + portable R2 home context
  let priorHistory: ConversationMessage[] = [];
  try {
    const historyRes = await actor.fetch(
      `https://agent-actor/threads/${encodeURIComponent(input.threadId)}/messages?limit=24`,
    );
    if (historyRes.ok) {
      const data = (await historyRes.json()) as { messages: ChatMessageRecord[] };
      priorHistory = toConversationHistory(data.messages, 20);
    }
  } catch {
    priorHistory = [];
  }

  // Load agent persona from Postgres and ensure starter R2 home exists
  let agentName = input.agentId;
  let agentKind = "personal";
  let approvalPolicy: ApprovalPolicy | undefined;
  try {
    const agentRow = await withDb(input.env, (db) =>
      db.query.agents.findFirst({
        columns: { name: true, kind: true, approvalPolicy: true },
        where: (a, { eq }) => eq(a.id, input.agentId),
      }),
    );
    if (agentRow) {
      agentName = agentRow.name;
      agentKind = agentRow.kind;
      approvalPolicy = agentRow.approvalPolicy;
    }
  } catch {
    // Fallback to agentId when DB is unavailable in tests
  }

  await ensureDefaultAgentHomeInR2(input.env, {
    agentId: input.agentId,
    displayName: agentName,
    kind: agentKind,
  });

  const extraInstructions = await loadAgentHomeContextFromR2(
    input.env,
    input.agentId,
    memoryBoundary,
  );

  // 2. Persist incoming turn in DO SQLite
  await actor.recordCloudTurn({
    threadId: input.threadId,
    taskId,
    role: input.incomingRole ?? "user",
    senderAgentId: input.senderAgentId ?? null,
    kind: "text",
    content: input.prompt,
    model: modelId,
  });

  await input.onEvent?.({
    type: "meta",
    taskId,
    threadId: input.threadId,
    agentId: input.agentId,
    model: modelId,
  });

  // 3. Stream Mastra agent with trusted RequestContext (and peer runner for live agent-to-agent replies)
  const mastra = createCloudMastra(input.env, {
    agentId: input.agentId,
    agentName,
    agentKind,
    isPeerCall: input.incomingRole === "peer_agent",
    memoryBoundary,
    approvalPolicy,
    extraInstructions,
  });
  const agent = mastra.getAgent("primaryAgent");
  const requestContext = createMeshRequestContext(
    input.env,
    {
      organizationId: input.organizationId,
      agentId: input.agentId,
      threadId: input.threadId,
      taskId,
      userId: input.userId,
      hopDepth: input.hopDepth ?? 0,
      memoryBoundary,
      isOwnerTurn: input.isOwnerTurn === true && (input.hopDepth ?? 0) === 0,
    },
    runMastraTurn,
  );

  const messages = [
    ...priorHistory,
    { role: "user" as const, content: input.prompt },
  ];

  const stream = await agent.stream(messages, {
    requestContext: requestContext as unknown as RequestContext,
    maxSteps: 8,
  });

  let fullText = "";
  for await (const chunk of stream.fullStream) {
    const c = chunk as {
      type: string;
      payload?: Record<string, unknown>;
    };

    if (c.type === "text-delta") {
      const delta = String(c.payload?.text ?? "");
      if (delta) {
        fullText += delta;
        await input.onEvent?.({ type: "text", delta });
      }
    } else if (c.type === "tool-call") {
      const toolName = String(c.payload?.toolName ?? "unknown");
      const args = c.payload?.args ?? {};
      await input.onEvent?.({ type: "tool_call", toolName, args });
      await actor.recordCloudTurn({
        threadId: input.threadId,
        taskId,
        role: "tool",
        senderAgentId: input.agentId,
        kind: "tool_call",
        content: JSON.stringify(args),
        toolName,
        model: modelId,
      });
    } else if (c.type === "tool-result") {
      const toolName = String(c.payload?.toolName ?? "unknown");
      const result = c.payload?.result ?? {};
      await input.onEvent?.({ type: "tool_result", toolName, result });
      await actor.recordCloudTurn({
        threadId: input.threadId,
        taskId,
        role: "tool",
        senderAgentId: input.agentId,
        kind: "tool_result",
        content: JSON.stringify(result),
        toolName,
        model: modelId,
      });
    }
  }

  const finalOutput = fullText || (await stream.text);
  const rawUsage = (await stream.usage) as
    | {
        inputTokens?: number;
        outputTokens?: number;
        cachedInputTokens?: number;
      }
    | undefined;
  const usage = {
    inputTokens: rawUsage?.inputTokens ?? 0,
    outputTokens: rawUsage?.outputTokens ?? 0,
    cachedTokens: rawUsage?.cachedInputTokens ?? 0,
  };

  // 4. Persist final assistant turn in DO SQLite
  await actor.recordCloudTurn({
    threadId: input.threadId,
    taskId,
    role: "assistant",
    senderAgentId: input.agentId,
    kind: "text",
    content: finalOutput,
    model: modelId,
  });

  // 5. Record usage ledger entry in AWS Postgres (best-effort so chat never fails on telemetry)
  try {
    await withDb(input.env, async (db) => {
      await db.insert(schema.usageEvents).values({
        id: `use_${crypto.randomUUID()}`,
        organizationId: input.organizationId,
        agentId: input.agentId,
        billingSource: "ai_gateway",
        provider: "mastra",
        model: modelId,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cachedTokens: usage.cachedTokens,
        costMicrocents: 0,
      });
    });
  } catch (err) {
    console.warn("[mastra] failed to record usage_events:", err);
  }

  await input.onEvent?.({
    type: "done",
    taskId,
    threadId: input.threadId,
    output: finalOutput,
    usage,
  });

  return {
    taskId,
    threadId: input.threadId,
    output: finalOutput,
    usage,
  };
}
