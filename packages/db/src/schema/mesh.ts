import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { organization, team, user } from "./auth.js";

/**
 * Every agent in the network—whether a user's Local BYOS microVM,
 * a Cloudflare Mastra system/template bot, or a Phase-3 Cloud VM PC.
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
    teamId: text("team_id").references(() => team.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    kind: text("kind").notNull().default("personal"), // personal | team_bot | system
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
  ],
);

/**
 * Fine-grained peer-to-peer permission graph.
 * Controls which agent (or team) can ask, delegate, or trigger another agent.
 */
export const agentGrants = pgTable(
  "agent_grants",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    fromAgentId: text("from_agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    toAgentId: text("to_agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    scopes: jsonb("scopes").$type<string[]>().notNull().default(["ask"]),
    requireApproval: boolean("require_approval").notNull().default(false),
    maxTasksPerHour: integer("max_tasks_per_hour").notNull().default(30),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("agent_grants_pair_idx").on(table.fromAgentId, table.toAgentId),
  ],
);

/**
 * Cloud-owned schedules & routines (dispatched by Cloudflare Workflows / DO Alarms).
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
    title: text("title").notNull(),
    providerSessionId: text("provider_session_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [index("threads_agent_idx").on(table.agentId)],
);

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
    fromAgentId: text("from_agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    routineId: text("routine_id").references(() => routines.id, {
      onDelete: "set null",
    }),
    workflowInstanceId: text("workflow_instance_id"),
    status: text("status").notNull().default("queued"), // queued | running | waiting_for_peer | waiting_for_approval | completed | failed | cancelled
    prompt: text("prompt").notNull(),
    output: text("output"),
    error: text("error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("tasks_target_status_idx").on(table.targetAgentId, table.status),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    taskId: text("task_id").references(() => tasks.id, { onDelete: "set null" }),
    role: text("role").notNull(), // user | assistant | peer_agent | tool | system
    senderAgentId: text("sender_agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    content: text("content").notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [index("messages_thread_idx").on(table.threadId)],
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
  (table) => [index("approvals_org_status_idx").on(table.organizationId, table.status)],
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
