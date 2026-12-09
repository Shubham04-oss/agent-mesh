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

const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Verifies a Composio webhook (Standard Webhooks format):
 * `webhook-signature: v1,<base64 HMAC-SHA256("${id}.${timestamp}.${rawBody}")>`.
 * `whsec_`-prefixed secrets are base64-decoded per the spec; others are used as UTF-8 bytes.
 */
export async function verifyComposioWebhook(
  secret: string | undefined,
  headers: Headers,
  rawBody: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const id = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  const signatureHeader = headers.get("webhook-signature");
  if (!secret || !id || !timestamp || !signatureHeader) return false;

  const ts = Number(timestamp);
  if (!Number.isInteger(ts) || Math.abs(nowSeconds - ts) > WEBHOOK_TOLERANCE_SECONDS) {
    return false;
  }

  let keyBytes: Uint8Array;
  try {
    keyBytes = secret.startsWith("whsec_")
      ? Uint8Array.from(atob(secret.slice(6)), (ch) => ch.charCodeAt(0))
      : new TextEncoder().encode(secret);
  } catch {
    return false; // malformed whsec_ secret: fail closed instead of throwing a 500
  }
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${rawBody}`),
  );
  const expected = btoa(String.fromCharCode(...new Uint8Array(mac)));

  // Header may carry several space-separated signatures (key rotation).
  return signatureHeader
    .split(" ")
    .some((entry) => entry.startsWith("v1,") && timingSafeEqual(entry.slice(3), expected));
}
