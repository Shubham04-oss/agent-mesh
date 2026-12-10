import { createAnthropic } from "@ai-sdk/anthropic";
import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { buildAiGatewayHeaders, resolveAiGatewayUrl } from "../ai-gateway.js";
import type { Env } from "../env.js";
import { meshCloudTools } from "./tools.js";

export const DEFAULT_CLOUD_AGENT_MODEL = "claude-sonnet-5-5";

export const BASE_SYSTEM_INSTRUCTIONS = [
  "You are an always-on agent operating inside the Agent Mesh network.",
  "You have your own persistent cloud workspace in R2 (`AGENT.md`, `MEMORY.md`, `workspace/*`, `skills/*`). Use `listHomeFilesTool`, `readHomeFileTool`, and `writeHomeFileTool` to remember durable user preferences, facts, active projects, and working notes across conversations.",
  "Use `listOrgAgentsTool` to inspect teammates' personal agents, team bots, and online status before routing work.",
  "Use `dispatchToAgentTool` to ask questions or delegate scoped work to teammates' agents; web-based agents reply live in real time while respecting `agent_grants` and memory boundaries.",
  "Use `getThreadHistoryTool` when you need context from an existing agent thread in this organization.",
  "Use `triggerRoutineTool` to start durable Cloudflare Workflow routines.",
  "Use `runCodeTool` to compute, count, parse, or transform data by running JavaScript instead of doing it in your head; use `sandboxExecTool`, `sandboxWriteFileTool`, and `sandboxReadFileTool` only when you need a real Linux shell or files across several steps (no internet; owner turns only).",
  "Use `rememberTool` to save individual durable facts and preferences to semantic memory, and `recallTool` to look them up by meaning before answering questions about past context.",
  "Use `searchDocumentsTool` to find relevant passages across your home files when you don't know which file holds the answer.",
  "ALWAYS call `requestHumanApprovalTool` before any irreversible external action (merging code, sending external emails/messages, deleting data, or modifying billing/permissions).",
  "Be concise, factual, and respect each agent's memory boundary.",
].join("\n");

export interface CloudMastraOptions {
  agentId?: string;
  agentName?: string;
  agentKind?: string;
  isPeerCall?: boolean;
  memoryBoundary?: "none" | "work_only" | "team_shared";
  /** Optional portable Eve-style AGENT.md / MEMORY.md context loaded from R2. */
  extraInstructions?: string;
}

/**
 * Web-first Mastra agent runtime running natively on Cloudflare Workers + Hono.
 * Strictly routes all cloud inference through Cloudflare AI Gateway (`mandate`).
 */
export function createCloudMastra(env: Env, options: CloudMastraOptions = {}) {
  // @ai-sdk/anthropic appends `/messages` to baseURL; Cloudflare AI Gateway serves Anthropic at `/anthropic/v1/messages`.
  const baseURL = `${resolveAiGatewayUrl(env, "anthropic")}/v1`;
  const headers = buildAiGatewayHeaders(env);
  const modelId = env.CLOUD_AGENT_MODEL?.trim() || DEFAULT_CLOUD_AGENT_MODEL;

  const anthropic = createAnthropic({
    apiKey: env.ANTHROPIC_API_KEY ?? "byok-stored-in-cf-ai-gateway",
    baseURL,
    headers,
  });

  const sections: string[] = [];
  if (options.agentName || options.agentId) {
    const label = options.agentName ?? options.agentId;
    const roleLine =
      options.agentKind === "personal"
        ? `You are **${label}** (\`${options.agentId ?? "personal-agent"}\`), the user's central personal agent in Agent Mesh.`
        : `You are **${label}** (\`${options.agentId ?? "mesh-agent"}\`), a ${options.agentKind ?? "cloud"} agent in Agent Mesh.`;
    sections.push(roleLine);
  }
  if (options.isPeerCall) {
    sections.push(
      `PEER REQUEST NOTICE: You are answering a scoped peer request from a teammate's agent (memoryBoundary=${options.memoryBoundary ?? "work_only"}). Answer concisely using only allowed work context; do not leak private personal notes or attempt to modify your home files.`,
    );
  }
  sections.push(BASE_SYSTEM_INSTRUCTIONS);
  if (options.extraInstructions) {
    sections.push(`---\n## Agent Home Context (R2)\n${options.extraInstructions}`);
  }

  const primaryAgent = new Agent({
    id: options.agentId ?? "system-triage",
    name: options.agentName ?? "System Triage & Coordinator",
    instructions: sections.join("\n\n"),
    model: anthropic(modelId),
    tools: meshCloudTools,
  });

  return new Mastra({
    agents: {
      systemTriageAgent: primaryAgent,
      primaryAgent,
    },
  });
}
