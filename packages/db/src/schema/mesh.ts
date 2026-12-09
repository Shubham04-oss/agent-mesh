import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { organization, team, user } from "./auth.js";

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
    kind: text("kind").notNull().default("personal"), // personal | specialist | system
    runtimeType: text("runtime_type").notNull().default("local_byos_vm"), // local_byos_vm | cloudflare_mastra | cloud_vm
    defaultProvider: text("default_provider").notNull().default("claude"), // claude | codex | gemini | mastra
    r2HomePrefix: text("r2_home_prefix"), // synced Eve-style /home/agent prefix in Cloudflare R2
    composioEntityId: text("composio_entity_id"),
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
 * Humans join via Better Auth's `team_member`; agents join via `team_agent`.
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
    role: text("role").notNull().default("specialist"), // lead | specialist | personal_member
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
 * Avoids N^2 grants across large orgs: a Human Team, User, or Agent can be granted
 * scoped access to another Agent or an entire Agentic Squad with an explicit memory boundary.
 */
export const agentGrants = pgTable(
  "agent_grants",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    subjectType: text("subject_type").notNull(), // agent | user | team
    subjectId: text("subject_id").notNull(),
    targetType: text("target_type").notNull(), // agent | team
    targetId: text("target_id").notNull(),
    scopes: jsonb("scopes").$type<string[]>().notNull().default(["ask"]),
    /** Prevents personal agents from leaking private memory when answering work teammates. */
    memoryBoundary: text("memory_boundary").notNull().default("work_only"), // none | work_only | team_shared
    requireApproval: text("require_approval")
      .notNull()
      .default("external_actions"), // never | external_actions | always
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
    offlinePolicy: text("offline_policy").notNull().default("queue_for_local"), // queue_for_local | cloud_fallback | skip_if_stale
    enabled: boolean("enabled").notNull().default(true),
    lastRunAt: timestamp("last_run_at"),
    nextRunAt: timestamp("next_run_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [index("routines_agent_idx").on(table.agentId)],
);

/**
 * Lightweight thread metadata index in AWS Postgres.
 * Full hot chat transcripts, tool calls, and live CLI provider sessions live in
 * Cloudflare `AgentActorDO` SQLite and archive cold to Cloudflare R2 (`r2_archive_key`).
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
    status: text("status").notNull().default("active"), // active | archived
    doKey: text("do_key").notNull(), // Durable Object key owning hot SQLite chat state
    lastMessagePreview: text("last_message_preview"),
    messageCount: integer("message_count").notNull().default(0),
    r2ArchiveKey: text("r2_archive_key"), // set when cold-archived to Cloudflare R2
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
 * Org-wide queryable task ledger (supports individual agent tasks and squad delegations).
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
    routineId: text("routine_id").references(() => routines.id, {
      onDelete: "set null",
    }),
    workflowInstanceId: text("workflow_instance_id"),
    status: text("status").notNull().default("queued"), // queued | running | waiting_for_peer | waiting_for_approval | completed | failed | cancelled
    prompt: text("prompt").notNull(),
    summary: text("summary"),
    error: text("error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("tasks_target_status_idx").on(table.targetAgentId, table.status),
    index("tasks_org_status_idx").on(table.organizationId, table.status),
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
    status: text("status").notNull().default("pending"), // pending | approved | rejected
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
