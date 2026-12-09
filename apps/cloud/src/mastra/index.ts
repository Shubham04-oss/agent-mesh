import { createAnthropic } from "@ai-sdk/anthropic";
import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import type { Env } from "../env.js";

/**
 * Cloud / System-level Mastra runtime running natively on Cloudflare Workers + Hono.
 * Routes inference through Cloudflare AI Gateway (which can forward to AWS Bedrock / GCP Vertex).
 * Local BYOS agents bypass this entirely and run on the user's own microVM subscription.
 */
export function createCloudMastra(env: Env) {
  const baseURL =
    env.CF_ACCOUNT_ID && env.CF_AI_GATEWAY_ID
      ? `https://gateway.ai.cloudflare.com/v1/${env.CF_ACCOUNT_ID}/${env.CF_AI_GATEWAY_ID}/anthropic`
      : undefined;

  const anthropic = createAnthropic({
    apiKey: env.ANTHROPIC_API_KEY ?? "missing-anthropic-key",
    ...(baseURL ? { baseURL } : {}),
  });

  const systemTriageAgent = new Agent({
    name: "System Triage & Coordinator",
    instructions: [
      "You are the always-on cloud system coordinator for an interconnected team of personal and team agents.",
      "Route incoming Slack, Linear, GitHub, and scheduled routine events to the right teammate agent.",
      "When a teammate's local BYOS daemon is offline, summarize the pending task clearly so it executes cleanly once they reconnect.",
    ].join(" "),
    model: anthropic("claude-sonnet-4-20250514"),
  });

  return new Mastra({
    agents: {
      systemTriageAgent,
    },
  });
}
