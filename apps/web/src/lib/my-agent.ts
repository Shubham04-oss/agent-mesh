import type { AvatarId, PolicyId } from "./onboarding";

/** The signed-in user's personal agent, as GET/PATCH /api/me/agent return it. */
export interface MyAgent {
  id: string;
  name: string;
  avatar: AvatarId;
  approvalPolicy: PolicyId;
  onboardedAt: string | null;
}

export type MyAgentResult =
  | { status: "ok"; agent: MyAgent }
  /** Signed out, or no active workspace / agent the user may use. */
  | { status: "unavailable"; httpStatus: number }
  | { status: "offline" };

/** Reads (and on first call provisions) the personal agent, saying why when it can't. */
export async function loadMyAgent(): Promise<MyAgentResult> {
  try {
    const res = await fetch("/api/me/agent", { credentials: "include" });
    if (!res.ok) return { status: "unavailable", httpStatus: res.status };
    return { status: "ok", agent: ((await res.json()) as { agent: MyAgent }).agent };
  } catch {
    return { status: "offline" };
  }
}

/** The personal agent, or null when it can't be read. */
export async function fetchMyAgent(): Promise<MyAgent | null> {
  const result = await loadMyAgent();
  return result.status === "ok" ? result.agent : null;
}

export interface MyAgentPatch {
  name?: string;
  avatar?: AvatarId;
  approvalPolicy?: PolicyId;
  onboarded?: true;
}

export async function patchMyAgent(patch: MyAgentPatch): Promise<MyAgent> {
  const res = await fetch("/api/me/agent", {
    method: "PATCH",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(`PATCH /api/me/agent → ${res.status}`);
  return ((await res.json()) as { agent: MyAgent }).agent;
}

/** Toolkit slugs the agent has live Composio connections for. Empty when Composio is off. */
export async function fetchConnectedToolkits(agentId: string): Promise<string[]> {
  try {
    const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/composio/toolkits`, { credentials: "include" });
    if (!res.ok) return [];
    return ((await res.json()) as { connected: string[] }).connected;
  } catch {
    return [];
  }
}

/** Starts a Composio connection; resolves to the provider's OAuth URL. */
export async function startComposioConnect(agentId: string, toolkit: string, callbackUrl: string): Promise<string> {
  const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/composio/connect`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ toolkit, callbackUrl }),
  });
  if (!res.ok) throw new Error(`connect ${toolkit} → ${res.status}`);
  const { redirectUrl } = (await res.json()) as { redirectUrl?: string };
  if (!redirectUrl) throw new Error(`connect ${toolkit}: no redirectUrl`);
  return redirectUrl;
}

/**
 * Where a just-signed-in user goes: an agent that hasn't been through
 * onboarding goes to /welcome (a scene change); everyone else takes the
 * light-speed jump into the workspace.
 */
export async function needsOnboarding(): Promise<boolean> {
  const agent = await fetchMyAgent();
  return Boolean(agent && !agent.onboardedAt);
}
