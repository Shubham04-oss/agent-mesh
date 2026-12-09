import { Composio, ValidationError, type IncomingTriggerPayload } from "@composio/core";
import type { Env, TriggerQueueMessage } from "../env.js";

/** Worker-safe Composio client (no telemetry / npm version check); null when COMPOSIO_API_KEY is unset. */
export function createComposio(env: Env): Composio | null {
  if (!env.COMPOSIO_API_KEY) return null;
  return new Composio({
    apiKey: env.COMPOSIO_API_KEY,
    allowTracking: false,
    disableVersionCheck: true,
  });
}

/**
 * Returns the agent's Composio tool-router session (Composio userId = agentId).
 * The session id lives in the agent's AgentActorDO; `forceNew` skips it and replaces it.
 * session.mcp.headers carries the project API key: it must stay inside the Worker.
 */
export async function resolveAgentSession(
  env: Env,
  composio: Composio,
  agentId: string,
  forceNew = false,
) {
  const actor = env.AGENT_ACTOR.get(env.AGENT_ACTOR.idFromName(agentId));
  const storedId = forceNew ? null : await actor.getComposioSessionId();
  if (storedId) {
    try {
      return await composio.use(storedId, { mcp: true });
    } catch (err) {
      if ((err as { status?: number }).status !== 404) throw err;
    }
  }
  const session = await composio.create(agentId, { mcp: true });
  await actor.setComposioSessionId(session.sessionId);
  return session;
}

/**
 * Builds the trigger queue message. Routing (org, agent, routine) comes only from the
 * trigger_subscriptions row; the verified webhook supplies event data only.
 * Composio retries reuse `webhook-id`, so it keys idempotency.
 */
export function buildTriggerQueueMessage(
  subscription: { organizationId: string; targetAgentId: string; routineId: string | null },
  event: IncomingTriggerPayload,
  webhookId: string,
  receivedAt = Date.now(),
): TriggerQueueMessage {
  return {
    source: "composio",
    organizationId: subscription.organizationId,
    targetAgentId: subscription.targetAgentId,
    ...(subscription.routineId ? { routineId: subscription.routineId } : {}),
    eventType: event.triggerSlug,
    toolkitSlug: event.toolkitSlug,
    payload: event.payload ?? {},
    idempotencyKey: `composio_${webhookId}`,
    receivedAt,
  };
}

/** HTTP status for Composio rejecting our input (unknown toolkit/slug, no connected account), else undefined. */
export function composioClientErrorStatus(err: unknown): 400 | 422 | undefined {
  if (err instanceof ValidationError) return 400;
  const { statusCode, status } = (err ?? {}) as { statusCode?: number; status?: number };
  const code = statusCode ?? status;
  // 401/403/429 mean our key or quota is the problem, so they stay server errors.
  return code && code >= 400 && code < 500 && ![401, 403, 429].includes(code) ? 422 : undefined;
}
