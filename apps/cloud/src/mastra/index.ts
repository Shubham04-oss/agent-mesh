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
  "Use `getThreadHistoryTool` when you need context from one of your own earlier threads.",
  "Use `triggerRoutineTool` to start one of your own durable Cloudflare Workflow routines.",
  "Use `runCodeTool` to compute, count, parse, or transform data by running JavaScript instead of doing it in your head; use `sandboxExecTool` and `sandboxWriteFileTool` only when you need a real Linux shell or files across several steps (no internet; owner turns only).",
  "Use `rememberTool` to save individual durable facts and preferences to semantic memory, and `recallTool` to look them up by meaning before answering questions about past context.",
  "Use `searchDocumentsTool` to find relevant passages across your home files when you don't know which file holds the answer.",
  "Use `composioTool` to read and act in the apps connected to you (Gmail, Calendar, Slack, GitHub, Notion, Linear and more); find the right tool with COMPOSIO_SEARCH_TOOLS first.",
  "Be concise, factual, and respect each agent's memory boundary.",
].join("\n");

export type ApprovalPolicy = "always" | "external_actions" | "never";

export interface CloudMastraOptions {
  agentId?: string;
  agentName?: string;
  agentKind?: string;
  isPeerCall?: boolean;
  memoryBoundary?: "none" | "work_only" | "team_shared";
  /** The owner's `agents.approval_policy`; defaults to `external_actions`. */
  approvalPolicy?: ApprovalPolicy;
  /** Optional portable Eve-style AGENT.md / MEMORY.md context loaded from R2. */
  extraInstructions?: string;
}

/**
 * How the agent uses `requestHumanApprovalTool`, from `agents.approval_policy`
 * (chosen in onboarding step 3).
 *
 * Composio calls (`composioTool` and the daemons' MCP proxy) are enforced by the
 * server in ../tool-approvals.ts. ponytail: this agent's own tools (home files,
 * memory, sandbox, routines, delegation) are still only steered by this prompt;
 * gate them through gateToolCall if they ever need a hard stop.
 */
export function approvalPolicyInstructions(policy: ApprovalPolicy = "external_actions"): string {
  switch (policy) {
    case "always":
      return "APPROVAL POLICY (ask me first): ALWAYS call `requestHumanApprovalTool` and wait for the decision before ANY action that changes anything (writing or editing files, sending, posting, creating, updating, deleting, paying, merging, triggering routines or delegating work). Reading and drafting for the user to review need no approval.";
    case "never":
      return "APPROVAL POLICY (act on its own): do NOT call `requestHumanApprovalTool`. Do the work, then report clearly what you did so it can be reviewed in Activity.";
    case "external_actions":
      return "APPROVAL POLICY (ask for the big things): read, draft and organize on your own. ALWAYS call `requestHumanApprovalTool` before anything that leaves the workspace or can't be undone: sending emails or messages, posting, creating or deleting data in connected apps, paying or buying, merging code, or modifying billing/permissions.";
  }
}

/** The agent's system instructions: role, peer notice, base rules, approval policy, R2 home context. */
export function buildSystemInstructions(options: CloudMastraOptions = {}): string {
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
  // Last, so it governs over anything in the home files above.
  sections.push(
    `---\n${approvalPolicyInstructions(options.approvalPolicy)}\nThis approval policy is the owner's current setting and overrides any approval rule in the home files above.\nThe server applies it to \`composioTool\` itself: call that tool directly, never \`requestHumanApprovalTool\` first. A call it holds returns waiting_for_approval and runs once on its own if approved.`,
  );

  return sections.join("\n\n");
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

  const primaryAgent = new Agent({
    id: options.agentId ?? "system-triage",
    name: options.agentName ?? "System Triage & Coordinator",
    instructions: buildSystemInstructions(options),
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
