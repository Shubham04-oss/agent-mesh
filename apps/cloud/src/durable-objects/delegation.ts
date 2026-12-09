import { MAX_DELEGATION_HOP_DEPTH } from "@agent-mesh/shared";

export type StoredTask = { hopDepth: number; rootTaskId: string };

export type HopDecision =
  | { ok: true; hopDepth: number; rootTaskId: string }
  | { ok: false; reason: string };

/**
 * Decides the next delegation hop from the parent task this DO actually dispatched.
 * Never trusts daemon-supplied hopDepth/rootTaskId.
 */
export function decideNextHop(parent: StoredTask | null): HopDecision {
  if (!parent) {
    return { ok: false, reason: "Delegation blocked: parentTaskId is not a task dispatched to this agent." };
  }
  const hopDepth = parent.hopDepth + 1;
  if (hopDepth > MAX_DELEGATION_HOP_DEPTH) {
    return {
      ok: false,
      reason: `Delegation blocked: max hop depth (${MAX_DELEGATION_HOP_DEPTH}) exceeded.`,
    };
  }
  return { ok: true, hopDepth, rootTaskId: parent.rootTaskId };
}
