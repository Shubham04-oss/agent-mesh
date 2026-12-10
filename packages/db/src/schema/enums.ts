import { pgEnum } from "drizzle-orm/pg-core";

export const teamKindEnum = pgEnum("team_kind", ["human", "hybrid", "agentic"]);

export const orchestrationModeEnum = pgEnum("orchestration_mode", [
  "peer_mesh",
  "coordinator",
]);

export const agentKindEnum = pgEnum("agent_kind", [
  "personal",
  "specialist",
  "system",
]);

export const agentRuntimeTypeEnum = pgEnum("agent_runtime_type", [
  "local_byos_vm",
  "cloudflare_mastra",
  "cloud_vm",
]);

export const providerKindEnum = pgEnum("provider_kind", [
  "claude",
  "codex",
  "gemini",
  "mastra",
]);

export const teamAgentRoleEnum = pgEnum("team_agent_role", [
  "lead",
  "specialist",
  "personal_member",
]);

export const grantSubjectTypeEnum = pgEnum("grant_subject_type", [
  "agent",
  "user",
  "team",
]);

export const grantTargetTypeEnum = pgEnum("grant_target_type", [
  "agent",
  "team",
]);

export const memoryBoundaryEnum = pgEnum("memory_boundary", [
  "none",
  "work_only",
  "team_shared",
]);

export const approvalPolicyEnum = pgEnum("approval_policy", [
  "never",
  "external_actions",
  "always",
]);

/** The moon colour a personal agent wears (chosen in onboarding). */
export const agentAvatarEnum = pgEnum("agent_avatar", [
  "silver",
  "ember",
  "violet",
  "ice",
  "rose",
]);

export const offlinePolicyEnum = pgEnum("offline_policy", [
  "queue_for_local",
  "cloud_fallback",
  "skip_if_stale",
]);

export const threadStatusEnum = pgEnum("thread_status", ["active", "archived"]);

export const taskStatusEnum = pgEnum("task_status", [
  "queued",
  "running",
  "waiting_for_peer",
  "waiting_for_approval",
  "completed",
  "failed",
  "cancelled",
]);

export const approvalStatusEnum = pgEnum("approval_status", [
  "pending",
  "approved",
  "rejected",
]);

export const billingSourceEnum = pgEnum("billing_source", [
  "byos",
  "byok",
  "ai_gateway",
]);

export const toolConnectionKindEnum = pgEnum("tool_connection_kind", [
  "composio",
  "mcp_remote",
  "mcp_local",
]);

export const skillScopeEnum = pgEnum("skill_scope", ["org", "team", "agent"]);
