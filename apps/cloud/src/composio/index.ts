import type { Env, TriggerQueueMessage } from "../env.js";

export interface ComposioTriggerPayload {
  type?: string;
  triggerName?: string;
  entityId?: string;
  organizationId?: string;
  targetAgentId?: string;
  data?: Record<string, unknown>;
}

/**
 * Builds the per-user Composio MCP Tool Router URL to inject into `/home/agent/mcp.json`.
 * OAuth tokens stay inside Composio's managed gateway and never enter the agent microVM.
 */
export function buildComposioMcpRouterUrl(entityId: string): string {
  return `https://mcp.composio.dev/router/${encodeURIComponent(entityId)}`;
}

/**
 * Normalizes an incoming Composio webhook trigger into a Cloudflare Queue message
 * so the target AgentActorDO (and its local BYOS daemon or Mastra fallback) wakes up reliably.
 */
export async function enqueueComposioTrigger(
  env: Env,
  payload: ComposioTriggerPayload,
): Promise<TriggerQueueMessage> {
  const msg: TriggerQueueMessage = {
    source: "composio",
    organizationId: payload.organizationId ?? "org-default",
    targetAgentId: payload.targetAgentId ?? payload.entityId ?? "agent-system-triage",
    eventType: payload.triggerName ?? payload.type ?? "composio.event",
    payload: payload.data ?? {},
    receivedAt: Date.now(),
  };

  await env.TRIGGERS_QUEUE.send(msg);
  return msg;
}
