import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { organization, team, user } from "./auth";
import {
  agentKindEnum,
  agentRuntimeTypeEnum,
  agentAvatarEnum,
  approvalPolicyEnum,
  approvalStatusEnum,
  billingSourceEnum,
  grantSubjectTypeEnum,
  grantTargetTypeEnum,
  memoryBoundaryEnum,
  offlinePolicyEnum,
  providerKindEnum,
  skillScopeEnum,
  taskStatusEnum,
  teamAgentRoleEnum,
  threadStatusEnum,
  toolConnectionKindEnum,
} from "./enums";

/**
 * Every agent in the network—whether a human's Personal Agent (Local BYOS microVM),
 * a Specialist Bot on a Hybrid/Agentic Team, or a Cloudflare Mastra System Agent.
 */
export const agents = pgTable(
  "agents",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    primaryTeamId: text("primary_team_id").references(() => team.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    kind: agentKindEnum("kind").notNull().default("personal"),
    runtimeType: agentRuntimeTypeEnum("runtime_type")
      .notNull()
      .default("local_byos_vm"),
    defaultProvider: providerKindEnum("default_provider")
      .notNull()
      .default("claude"),
    r2HomePrefix: text("r2_home_prefix"),
    composioEntityId: text("composio_entity_id"),
    // Onboarding: the moon colour, how much it may do alone, and when setup finished.
    avatar: agentAvatarEnum("avatar").notNull().default("silver"),
    approvalPolicy: approvalPolicyEnum("approval_policy")
      .notNull()
      .default("external_actions"),
    onboardedAt: timestamp("onboarded_at"),
    dailyTokenLimit: integer("daily_token_limit"),
    monthlyBudgetMicrocents: bigint("monthly_budget_microcents", {
      mode: "number",
    }),
    isOnline: boolean("is_online").notNull().default(false),
    lastSeenAt: timestamp("last_seen_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("agents_org_idx").on(table.organizationId),
    index("agents_owner_idx").on(table.ownerUserId),
    uniqueIndex("agents_org_slug_uniq").on(table.organizationId, table.slug),
  ],
);

/**
 * Links agents into Human, Hybrid, or pure Agentic Teams (squads).
 */
export const teamAgents = pgTable(
  "team_agent",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => team.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    role: teamAgentRoleEnum("role").notNull().default("specialist"),
    canRespondToExternal: boolean("can_respond_to_external")
      .notNull()
      .default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("team_agent_pair_uniq").on(table.teamId, table.agentId),
    index("team_agent_agent_idx").on(table.agentId),
  ],
);

/**
 * Polymorphic Subject -> Target permission graph.
 * Enforces scopes, memory isolation boundaries, approval gates, and rate/token caps.
 */
export const agentGrants = pgTable(
  "agent_grants",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    subjectType: grantSubjectTypeEnum("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    targetType: grantTargetTypeEnum("target_type").notNull(),
    targetId: text("target_id").notNull(),
    scopes: jsonb("scopes").$type<string[]>().notNull().default(["ask"]),
    memoryBoundary: memoryBoundaryEnum("memory_boundary")
      .notNull()
      .default("work_only"),
    requireApproval: approvalPolicyEnum("require_approval")
      .notNull()
      .default("external_actions"),
    maxTasksPerHour: integer("max_tasks_per_hour").notNull().default(30),
    dailyTokenBudget: integer("daily_token_budget"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("agent_grants_subject_idx").on(
      table.organizationId,
      table.subjectType,
      table.subjectId,
    ),
    index("agent_grants_target_idx").on(
      table.organizationId,
      table.targetType,
      table.targetId,
    ),
  ],
);

/**
 * Cloud-owned schedules & routines (executed by Cloudflare Workflows / DO Alarms).
 */
export const routines = pgTable(
  "routines",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    teamId: text("team_id").references(() => team.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    cronExpression: text("cron_expression").notNull(),
    timezone: text("timezone").notNull().default("UTC"),
    prompt: text("prompt").notNull(),
    offlinePolicy: offlinePolicyEnum("offline_policy")
      .notNull()
      .default("queue_for_local"),
    enabled: boolean("enabled").notNull().default(true),
    lastRunAt: timestamp("last_run_at"),
    nextRunAt: timestamp("next_run_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [index("routines_agent_idx").on(table.agentId)],
);

/**
 * Lightweight thread metadata index in AWS Postgres.
 * Full hot chat transcripts & CLI sessions live in Cloudflare `AgentActorDO` SQLite
 * and cold-archive to Cloudflare R2 (`r2_archive_key`).
 */
export const threads = pgTable(
  "threads",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    teamId: text("team_id").references(() => team.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    status: threadStatusEnum("status").notNull().default("active"),
    doKey: text("do_key").notNull(),
    lastMessagePreview: text("last_message_preview"),
    messageCount: integer("message_count").notNull().default(0),
    r2ArchiveKey: text("r2_archive_key"),
    lastActivityAt: timestamp("last_activity_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("threads_agent_activity_idx").on(table.agentId, table.lastActivityAt),
    index("threads_team_idx").on(table.teamId),
  ],
);

/**
 * Org-wide queryable task ledger with delegation-chain loop protection
 * (`parentTaskId`, `rootTaskId`, `hopDepth`) and webhook/queue `idempotencyKey`.
 */
export const tasks = pgTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    targetAgentId: text("target_agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    targetTeamId: text("target_team_id").references(() => team.id, {
      onDelete: "set null",
    }),
    fromAgentId: text("from_agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    parentTaskId: text("parent_task_id"),
    rootTaskId: text("root_task_id"),
    /** Incremented on every peer hop; hard-capped (default max 5) to block infinite delegation loops. */
    hopDepth: integer("hop_depth").notNull().default(0),
    /** Deduplicates at-least-once deliveries from Cloudflare Queues and Composio webhooks. */
    idempotencyKey: text("idempotency_key"),
    routineId: text("routine_id").references(() => routines.id, {
      onDelete: "set null",
    }),
    workflowInstanceId: text("workflow_instance_id"),
    status: taskStatusEnum("status").notNull().default("queued"),
    prompt: text("prompt").notNull(),
    summary: text("summary"),
    error: text("error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("tasks_target_status_idx").on(table.targetAgentId, table.status),
    index("tasks_org_status_idx").on(table.organizationId, table.status),
    index("tasks_root_idx").on(table.rootTaskId),
    uniqueIndex("tasks_org_idempotency_uniq").on(
      table.organizationId,
      table.idempotencyKey,
    ),
  ],
);

export const approvals = pgTable(
  "approvals",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    reason: text("reason").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    status: approvalStatusEnum("status").notNull().default("pending"),
    decidedByUserId: text("decided_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    decidedAt: timestamp("decided_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("approvals_org_status_idx").on(table.organizationId, table.status),
  ],
);

/**
 * Token & cost ledger powering Paperclip-style hard budgets, rate metering,
 * and billing analytics across BYOS, BYOK, and Cloudflare AI Gateway (`mandate`).
 */
export const usageEvents = pgTable(
  "usage_events",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    taskId: text("task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    billingSource: billingSourceEnum("billing_source").notNull(),
    provider: providerKindEnum("provider").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cachedTokens: integer("cached_tokens").notNull().default(0),
    costMicrocents: bigint("cost_microcents", { mode: "number" })
      .notNull()
      .default(0),
    aiGatewayLogId: text("ai_gateway_log_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("usage_events_org_time_idx").on(
      table.organizationId,
      table.createdAt,
    ),
    index("usage_events_agent_time_idx").on(table.agentId, table.createdAt),
  ],
);

/**
 * Connected external SaaS apps (Composio) and custom MCP servers scoped to
 * a user, agent, or team. OAuth tokens never live inside agent microVMs.
 */
export const toolConnections = pgTable(
  "tool_connections",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    agentId: text("agent_id").references(() => agents.id, {
      onDelete: "cascade",
    }),
    teamId: text("team_id").references(() => team.id, { onDelete: "cascade" }),
    kind: toolConnectionKindEnum("kind").notNull().default("composio"),
    appSlug: text("app_slug").notNull(), // e.g. slack, linear, github, gmail, custom-mcp
    externalAccountId: text("external_account_id"), // Composio connectedAccountId
    mcpEndpointUrl: text("mcp_endpoint_url"),
    scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
    status: text("status").notNull().default("active"), // active | expired | revoked
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("tool_connections_org_app_idx").on(
      table.organizationId,
      table.appSlug,
    ),
    index("tool_connections_agent_idx").on(table.agentId),
  ],
);

/**
 * Maps inbound Composio webhook triggers (or AWS EventBridge rules) to the
 * exact agent/routine that should wake up when external events fire.
 */
export const triggerSubscriptions = pgTable(
  "trigger_subscriptions",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    toolConnectionId: text("tool_connection_id").references(
      () => toolConnections.id,
      { onDelete: "cascade" },
    ),
    targetAgentId: text("target_agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    routineId: text("routine_id").references(() => routines.id, {
      onDelete: "set null",
    }),
    externalTriggerId: text("external_trigger_id").notNull(), // Composio trigger instance ID
    triggerType: text("trigger_type").notNull(), // e.g. SLACK_RECEIVE_MESSAGE, LINEAR_ISSUE_CREATED
    filterConfig: jsonb("filter_config").$type<Record<string, unknown>>(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("trigger_subs_external_uniq").on(table.externalTriggerId),
    index("trigger_subs_agent_idx").on(table.targetAgentId),
  ],
);

/**
 * Canonical registry of portable Eve/Hermes-style `.md` skills stored in Cloudflare R2.
 * Org & team skills mount read-only (`/home/agent/skills-ro/`); agent skills are writable.
 */
export const skills = pgTable(
  "skills",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    scope: skillScopeEnum("scope").notNull().default("agent"),
    teamId: text("team_id").references(() => team.id, { onDelete: "cascade" }),
    agentId: text("agent_id").references(() => agents.id, {
      onDelete: "cascade",
    }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    version: integer("version").notNull().default(1),
    r2Key: text("r2_key").notNull(),
    readOnly: boolean("read_only").notNull().default(false),
    approvedByUserId: text("approved_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("skills_org_scope_idx").on(table.organizationId, table.scope),
    index("skills_team_idx").on(table.teamId),
    index("skills_agent_idx").on(table.agentId),
  ],
);

/**
 * Append-only enterprise B2B audit trail (grant edits, approvals, SSO/SCIM, daemon revocations).
 */
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    actorAgentId: text("actor_agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(), // e.g. grant.created, approval.approved, daemon.revoked, scim.user_deprovisioned
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id").notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("audit_logs_org_time_idx").on(table.organizationId, table.createdAt),
    index("audit_logs_resource_idx").on(table.resourceType, table.resourceId),
  ],
);

/**
 * Paired local BYOS daemons (authenticated via Better Auth device/PKCE flow).
 */
export const daemonDevices = pgTable(
  "daemon_devices",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    platform: text("platform").notNull(), // darwin | linux | win32
    driver: text("driver").notNull(), // apple-container | podman | local-dev
    tokenHash: text("token_hash").notNull(),
    revokedAt: timestamp("revoked_at"),
    lastSeenAt: timestamp("last_seen_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [index("daemon_devices_user_idx").on(table.userId)],
);
