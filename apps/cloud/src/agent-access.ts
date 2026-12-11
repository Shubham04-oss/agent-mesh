/** The agent fields that decide who may use it. */
export interface AgentAccessRow {
  organizationId: string;
  kind: string;
  ownerUserId: string | null;
}

/**
 * A caller may use an agent when it is in the caller's active organization and, for a
 * personal agent, the caller owns it. Other members of the org cannot reach someone else's
 * personal agent (chat, home, threads, tasks, Composio, routines, approvals, UI socket).
 */
export function canAccessAgent(
  agent: AgentAccessRow | undefined | null,
  caller: { organizationId: string | null; userId: string | null },
): boolean {
  if (!agent || !caller.organizationId || agent.organizationId !== caller.organizationId) return false;
  if (agent.kind === "personal") return Boolean(caller.userId) && agent.ownerUserId === caller.userId;
  return true;
}
