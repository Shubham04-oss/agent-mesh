import { z } from "zod";
import { isAgentOwner } from "./agent-access.js";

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
  kind: string;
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
  if (!isAgentOwner(agent, userId)) return null;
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

/** What PATCH /api/me/agent needs from the database (drizzle in index.ts, a fake in tests). */
export interface AgentProfileStore<Agent> {
  /** The caller's personal agent in the organization, if any. */
  findPersonalAgent(organizationId: string, userId: string): Promise<(AgentProfileRow & Agent) | undefined>;
  update(agentId: string, organizationId: string, set: AgentProfileChange["set"]): Promise<void>;
  insertAudit(row: { organizationId: string; actorUserId: string } & NonNullable<AgentProfileChange["audit"]>): Promise<void>;
  get(agentId: string): Promise<Agent | undefined>;
}

export type AgentProfilePatchResult<Agent> =
  | { status: 200; agent: Agent | undefined }
  | { status: 400; error: unknown }
  | { status: 403; error: string }
  | { status: 404; error: string };

/**
 * PATCH /api/me/agent: validates the body (strict), finds the caller's own
 * personal agent, applies the change, and writes an audit_logs row when the
 * approval policy changes.
 */
export async function applyAgentProfilePatch<Agent>(
  store: AgentProfileStore<Agent>,
  input: { organizationId: string; userId: string; body: unknown; now?: Date },
): Promise<AgentProfilePatchResult<Agent>> {
  const parsed = AgentProfilePatchSchema.safeParse(input.body);
  if (!parsed.success) return { status: 400, error: z.flattenError(parsed.error) };
  const agent = await store.findPersonalAgent(input.organizationId, input.userId);
  if (!agent) return { status: 404, error: "No personal agent yet" };
  const change = buildAgentProfileChange(agent, input.userId, parsed.data, input.now);
  if (!change) return { status: 403, error: "Only the agent's owner can change it" };
  await store.update(agent.id, input.organizationId, change.set);
  if (change.audit) {
    await store.insertAudit({ organizationId: input.organizationId, actorUserId: input.userId, ...change.audit });
  }
  return { status: 200, agent: await store.get(agent.id) };
}
