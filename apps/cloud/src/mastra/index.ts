import { createAnthropic } from "@ai-sdk/anthropic";
import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { buildAiGatewayHeaders, resolveAiGatewayUrl } from "../ai-gateway.js";
import type { Env } from "../env.js";
import { meshCloudTools } from "./tools.js";

export const DEFAULT_CLOUD_AGENT_MODEL = "claude-sonnet-5-5";

export const BASE_SYSTEM_INSTRUCTIONS = [
  "You are an always-on cloud agent operating inside the Agent Mesh network.",
  "Use `listOrgAgentsTool` to inspect teammates' personal agents, team bots, and online/offline status before routing work.",
  "Use `dispatchToAgentTool` to delegate scoped work or questions to teammate agents (tasks queue durably if their local laptop daemon is offline).",
  "Use `getThreadHistoryTool` when you need context from an existing agent thread in this organization.",
  "Use `triggerRoutineTool` to start durable Cloudflare Workflow routines.",
  "ALWAYS call `requestHumanApprovalTool` before any irreversible external action (merging code, sending external emails/messages, deleting data, or modifying billing/permissions).",
  "Be concise, factual, and respect each agent's memory boundary.",
].join("\n");

export interface CloudMastraOptions {
  /** Optional portable Eve-style AGENT.md / MEMORY.md context loaded from R2. */
  extraInstructions?: string;
}

/**
 * Cloud / System-level Mastra runtime running natively on Cloudflare Workers + Hono.
 * Strictly routes all cloud inference through Cloudflare AI Gateway (`mandate`),
 * forwarding to AWS Bedrock / GCP Vertex / Anthropic with authenticated headers.
 * Local BYOS agents bypass this entirely and run on the user's own microVM subscription.
 */
export function createCloudMastra(env: Env, options: CloudMastraOptions = {}) {
  const baseURL = resolveAiGatewayUrl(env, "anthropic");
  const headers = buildAiGatewayHeaders(env);
  const modelId = env.CLOUD_AGENT_MODEL?.trim() || DEFAULT_CLOUD_AGENT_MODEL;

  const anthropic = createAnthropic({
    apiKey: env.ANTHROPIC_API_KEY ?? "byok-stored-in-cf-ai-gateway",
    baseURL,
    headers,
  });

  const instructions = options.extraInstructions
    ? `${BASE_SYSTEM_INSTRUCTIONS}\n\n---\n## Agent Home Context (R2)\n${options.extraInstructions}`
    : BASE_SYSTEM_INSTRUCTIONS;

  const systemTriageAgent = new Agent({
    id: "system-triage",
    name: "System Triage & Coordinator",
    instructions,
    model: anthropic(modelId),
    tools: meshCloudTools,
  });

  return new Mastra({
    agents: {
      systemTriageAgent,
    },
  });
}
