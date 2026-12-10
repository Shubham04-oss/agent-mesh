import { z } from "zod";

/**
 * The personal agent's owner-editable profile (onboarding and settings):
 * its name, moon colour, how much it may do on its own, and whether setup
 * has finished. Values mirror the pgEnums in packages/db/src/schema/enums.ts.
 */
export const AGENT_AVATARS = ["silver", "ember", "violet", "ice", "rose"] as const;
export const APPROVAL_POLICIES = ["always", "external_actions", "never"] as const;

/** The six toolkits onboarding offers (Composio toolkit slugs, per docs.composio.dev/toolkits). */
export const ONBOARDING_TOOLKITS = ["gmail", "googlecalendar", "slack", "github", "notion", "linear"] as const;

export const AgentProfilePatchSchema = z
  .object({
    name: z.string().trim().min(1).max(24).optional(),
    avatar: z.enum(AGENT_AVATARS).optional(),
    approvalPolicy: z.enum(APPROVAL_POLICIES).optional(),
    onboarded: z.literal(true).optional(),
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, { message: "Nothing to update" });

export type AgentProfilePatch = z.infer<typeof AgentProfilePatchSchema>;

export interface AgentProfileRow {
  id: string;
  organizationId: string;
  ownerUserId: string | null;
  approvalPolicy: (typeof APPROVAL_POLICIES)[number];
  onboardedAt: Date | null;
}

export interface AgentProfileChange {
  set: {
    name?: string;
    avatar?: (typeof AGENT_AVATARS)[number];
    approvalPolicy?: (typeof APPROVAL_POLICIES)[number];
    onboardedAt?: Date;
    updatedAt: Date;
  };
  /** Present when the approval policy actually changes: written to audit_logs. */
  audit?: {
    action: "agent.approval_policy_changed";
    resourceType: "agent";
    resourceId: string;
    metadata: { from: string; to: string };
  };
}

/**
 * Builds the update for a validated patch. Only the agent's owner may change
 * it (returns null otherwise). `onboarded` sets onboardedAt once and never
 * moves it.
 */
export function buildAgentProfileChange(
  agent: AgentProfileRow,
  userId: string,
  patch: AgentProfilePatch,
  now: Date = new Date(),
): AgentProfileChange | null {
  if (agent.ownerUserId !== userId) return null;
  const set: AgentProfileChange["set"] = { updatedAt: now };
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.avatar !== undefined) set.avatar = patch.avatar;
  if (patch.approvalPolicy !== undefined) set.approvalPolicy = patch.approvalPolicy;
  if (patch.onboarded && !agent.onboardedAt) set.onboardedAt = now;

  const change: AgentProfileChange = { set };
  if (patch.approvalPolicy !== undefined && patch.approvalPolicy !== agent.approvalPolicy) {
    change.audit = {
      action: "agent.approval_policy_changed",
      resourceType: "agent",
      resourceId: agent.id,
      metadata: { from: agent.approvalPolicy, to: patch.approvalPolicy },
    };
  }
  return change;
}

/** Connected toolkit slugs from a Composio session.toolkits() page. */
export function connectedToolkitSlugs(items: ReadonlyArray<{ slug: string; connection?: { isActive: boolean } | undefined }>): string[] {
  return items.filter((item) => item.connection?.isActive).map((item) => item.slug.toLowerCase());
}
