import { z } from "zod";

export const AgentRuntimeTypeSchema = z.enum([
  "local_byos_vm",
  "cloudflare_mastra",
  "cloud_vm",
]);
export type AgentRuntimeType = z.infer<typeof AgentRuntimeTypeSchema>;

export const OfflinePolicySchema = z.enum([
  "queue_for_local",
  "cloud_fallback",
  "skip_if_stale",
]);
export type OfflinePolicy = z.infer<typeof OfflinePolicySchema>;

export const TaskStatusSchema = z.enum([
  "queued",
  "running",
  "waiting_for_peer",
  "waiting_for_approval",
  "completed",
  "failed",
  "cancelled",
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TeamKindSchema = z.enum(["human", "hybrid", "agentic"]);
export type TeamKind = z.infer<typeof TeamKindSchema>;

export const OrchestrationModeSchema = z.enum(["peer_mesh", "coordinator"]);
export type OrchestrationMode = z.infer<typeof OrchestrationModeSchema>;

export const GrantSubjectTypeSchema = z.enum(["agent", "user", "team"]);
export type GrantSubjectType = z.infer<typeof GrantSubjectTypeSchema>;

export const GrantTargetTypeSchema = z.enum(["agent", "team"]);
export type GrantTargetType = z.infer<typeof GrantTargetTypeSchema>;

export const MemoryBoundarySchema = z.enum(["none", "work_only", "team_shared"]);
export type MemoryBoundary = z.infer<typeof MemoryBoundarySchema>;

export const ApprovalPolicySchema = z.enum([
  "never",
  "external_actions",
  "always",
]);
export type ApprovalPolicy = z.infer<typeof ApprovalPolicySchema>;

export const GrantScopeSchema = z.enum([
  "ask",
  "delegate",
  "read_status",
  "trigger_routine",
  "view_threads",
]);
export type GrantScope = z.infer<typeof GrantScopeSchema>;

export const ChatMessageRecordSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  taskId: z.string().nullable(),
  role: z.enum(["user", "assistant", "peer_agent", "tool", "system"]),
  senderAgentId: z.string().nullable(),
  kind: z.enum(["text", "tool_call", "tool_result", "status", "error"]),
  content: z.string(),
  toolName: z.string().nullable(),
  createdAt: z.number(),
});
export type ChatMessageRecord = z.infer<typeof ChatMessageRecordSchema>;

export const DaemonHelloFrameSchema = z.object({
  type: z.literal("daemon.hello"),
  agentId: z.string().min(1),
  deviceId: z.string().min(1),
  providers: z.array(z.string()),
  driver: z.string(),
  timestamp: z.number(),
});

export const MAX_DELEGATION_HOP_DEPTH = 5;

export const TaskDispatchFrameSchema = z.object({
  type: z.literal("task.dispatch"),
  taskId: z.string().min(1),
  threadId: z.string().min(1),
  agentId: z.string().min(1),
  fromAgentId: z.string().nullable().optional(),
  parentTaskId: z.string().optional(),
  rootTaskId: z.string().optional(),
  hopDepth: z.number().int().min(0).max(MAX_DELEGATION_HOP_DEPTH).default(0),
  idempotencyKey: z.string().optional(),
  prompt: z.string().min(1),
  provider: z.enum(["claude", "codex", "gemini", "mastra"]).default("claude"),
  model: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const TaskStreamFrameSchema = z.object({
  type: z.literal("task.stream"),
  taskId: z.string().min(1),
  threadId: z.string().optional(),
  agentId: z.string().min(1),
  kind: z.enum(["text", "tool_call", "tool_result", "status", "error"]),
  content: z.string(),
  toolName: z.string().optional(),
  providerSessionId: z.string().optional(),
  timestamp: z.number(),
});

export const TaskResultFrameSchema = z.object({
  type: z.literal("task.result"),
  taskId: z.string().min(1),
  threadId: z.string().optional(),
  agentId: z.string().min(1),
  status: z.enum(["completed", "failed", "cancelled"]),
  output: z.string(),
  error: z.string().optional(),
  providerSessionId: z.string().optional(),
  timestamp: z.number(),
});

export const PeerAskFrameSchema = z.object({
  type: z.literal("peer.ask"),
  correlationId: z.string().min(1),
  fromAgentId: z.string().min(1),
  toAgentId: z.string().min(1),
  parentTaskId: z.string().optional(),
  rootTaskId: z.string().optional(),
  hopDepth: z.number().int().min(0).max(MAX_DELEGATION_HOP_DEPTH).default(0),
  question: z.string().min(1),
  context: z.string().optional(),
  timeoutSeconds: z.number().int().positive().default(300),
});

export const PeerReplyFrameSchema = z.object({
  type: z.literal("peer.reply"),
  correlationId: z.string().min(1),
  fromAgentId: z.string().min(1),
  toAgentId: z.string().min(1),
  answer: z.string(),
  status: z.enum(["answered", "denied", "timed_out", "failed"]),
});

export const ApprovalRequestFrameSchema = z.object({
  type: z.literal("approval.request"),
  approvalId: z.string().min(1),
  taskId: z.string().min(1),
  agentId: z.string().min(1),
  action: z.string().min(1),
  reason: z.string().min(1),
  payload: z.record(z.string(), z.unknown()).optional(),
});

export const ApprovalResolveFrameSchema = z.object({
  type: z.literal("approval.resolve"),
  approvalId: z.string().min(1),
  decision: z.enum(["approved", "rejected"]),
  decidedByUserId: z.string().min(1),
  note: z.string().optional(),
  /** For a held tool call: what the approved replay returned, or the rejection. */
  outcome: z.record(z.string(), z.unknown()).optional(),
});

export const HeartbeatFrameSchema = z.object({
  type: z.enum(["heartbeat.ping", "heartbeat.pong"]),
  timestamp: z.number(),
});

export const MeshFrameSchema = z.discriminatedUnion("type", [
  DaemonHelloFrameSchema,
  TaskDispatchFrameSchema,
  TaskStreamFrameSchema,
  TaskResultFrameSchema,
  PeerAskFrameSchema,
  PeerReplyFrameSchema,
  ApprovalRequestFrameSchema,
  ApprovalResolveFrameSchema,
  z.object({ type: z.literal("heartbeat.ping"), timestamp: z.number() }),
  z.object({ type: z.literal("heartbeat.pong"), timestamp: z.number() }),
]);

export type MeshFrame = z.infer<typeof MeshFrameSchema>;
export type TaskDispatchFrame = z.infer<typeof TaskDispatchFrameSchema>;
export type TaskStreamFrame = z.infer<typeof TaskStreamFrameSchema>;
export type TaskResultFrame = z.infer<typeof TaskResultFrameSchema>;
export type PeerAskFrame = z.infer<typeof PeerAskFrameSchema>;
export type PeerReplyFrame = z.infer<typeof PeerReplyFrameSchema>;
export type ApprovalRequestFrame = z.infer<typeof ApprovalRequestFrameSchema>;
export type ApprovalResolveFrame = z.infer<typeof ApprovalResolveFrameSchema>;
