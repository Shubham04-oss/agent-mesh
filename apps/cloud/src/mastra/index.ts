import { createAnthropic } from "@ai-sdk/anthropic";
import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { buildAiGatewayHeaders, resolveAiGatewayUrl } from "../ai-gateway.js";
import type { Env } from "../env.js";

/**
 * Cloud / System-level Mastra runtime running natively on Cloudflare Workers + Hono.
 * Strictly routes all cloud inference through Cloudflare AI Gateway (`mandate`),
 * forwarding to AWS Bedrock / GCP Vertex / Anthropic with authenticated headers.
 * Local BYOS agents bypass this entirely and run on the user's own microVM subscription.
 */
export function createCloudMastra(env: Env) {
  const baseURL = resolveAiGatewayUrl(env, "anthropic");
  const headers = buildAiGatewayHeaders(env);

  const anthropic = createAnthropic({
    apiKey: env.ANTHROPIC_API_KEY ?? "byok-stored-in-cf-ai-gateway",
    baseURL,
    headers,
  });

  const systemTriageAgent = new Agent({
    id: "system-triage",
    name: "System Triage & Coordinator",
    instructions: [
      "You are the always-on cloud system coordinator for an interconnected team of personal and team agents.",
      "Route incoming Slack, Linear, GitHub, and scheduled routine events to the right teammate agent.",
      "When a teammate's local BYOS daemon is offline, summarize the pending task clearly so it executes cleanly once they reconnect.",
    ].join(" "),
    model: anthropic(env.CLOUD_AGENT_MODEL || "claude-sonnet-5-5"),
  });

  return new Mastra({
    agents: {
      systemTriageAgent,
    },
  });
}
