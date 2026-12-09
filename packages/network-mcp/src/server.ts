import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export interface NetworkBridgeOptions {
  agentId: string;
  daemonBaseUrl: string;
  /** Task the calling CLI is running (AGENT_MESH_CURRENT_TASK_ID); peer asks are rejected without it. */
  currentTaskId?: string;
}

async function postBridge(
  baseUrl: string,
  path: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Daemon bridge ${path} failed (${res.status}): ${text}`);
  }
  return text ? JSON.parse(text) : { ok: true };
}

/**
 * Local MCP server exposed inside every agent's microVM (`/home/agent/mcp.json`).
 * Gives Claude Code, Codex, Gemini CLI, and Mastra agents identical network primitives
 * for talking to teammates' agents, requesting human approvals, and scheduling routines.
 */
export function createNetworkMcpServer(options: NetworkBridgeOptions): McpServer {
  const server = new McpServer({
    name: "agent-mesh-network",
    version: "0.1.0",
  });

  server.tool(
    "ask_teammate_agent",
    "Ask a teammate's personal or team agent a scoped question through the Agent Mesh cloud relay.",
    {
      toAgentId: z.string().min(1).describe("Target teammate or team agent ID"),
      question: z.string().min(1).describe("Clear, scoped question to ask"),
      context: z.string().optional().describe("Minimum non-sensitive context"),
      timeoutSeconds: z.number().int().positive().default(300),
    },
    async ({ toAgentId, question, context, timeoutSeconds }) => {
      const result = await postBridge(
        options.daemonBaseUrl,
        "/internal/network/ask-peer",
        {
          fromAgentId: options.agentId,
          parentTaskId: options.currentTaskId,
          toAgentId,
          question,
          context,
          timeoutSeconds,
        },
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.tool(
    "delegate_task",
    "Hand off a scoped task asynchronously to another teammate's agent or team specialist bot.",
    {
      toAgentId: z.string().min(1),
      prompt: z.string().min(1),
      provider: z.enum(["claude", "codex", "gemini", "mastra"]).default("claude"),
    },
    async ({ toAgentId, prompt, provider }) => {
      const result = await postBridge(
        options.daemonBaseUrl,
        "/internal/network/delegate",
        {
          fromAgentId: options.agentId,
          toAgentId,
          prompt,
          provider,
        },
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.tool(
    "reply_to_task",
    "Send a scoped answer back to a requesting teammate agent using its correlationId.",
    {
      correlationId: z.string().min(1),
      toAgentId: z.string().min(1),
      answer: z.string().min(1),
    },
    async ({ correlationId, toAgentId, answer }) => {
      const result = await postBridge(
        options.daemonBaseUrl,
        "/internal/network/reply-peer",
        {
          correlationId,
          fromAgentId: options.agentId,
          toAgentId,
          answer,
          status: "answered",
        },
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.tool(
    "request_human_approval",
    "Pause an irreversible or sensitive action and request explicit approval from the human owner.",
    {
      taskId: z.string().min(1),
      action: z.string().min(1),
      reason: z.string().min(1),
    },
    async ({ taskId, action, reason }) => {
      const result = await postBridge(
        options.daemonBaseUrl,
        "/internal/network/approval",
        {
          agentId: options.agentId,
          taskId,
          action,
          reason,
        },
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.tool(
    "schedule_routine",
    "Register or trigger a cloud-owned recurring routine on Cloudflare Workflows.",
    {
      routineId: z.string().min(1),
      prompt: z.string().min(1),
      offlinePolicy: z
        .enum(["queue_for_local", "cloud_fallback", "skip_if_stale"])
        .default("queue_for_local"),
    },
    async ({ routineId, prompt, offlinePolicy }) => {
      const result = await postBridge(
        options.daemonBaseUrl,
        "/internal/network/routine",
        {
          agentId: options.agentId,
          routineId,
          prompt,
          offlinePolicy,
        },
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  return server;
}
