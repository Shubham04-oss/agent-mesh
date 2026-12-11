import type { AgentActorDO } from "./durable-objects/agent-actor.js";
import type { AuthLimiterDO } from "./durable-objects/auth-limiter.js";
import type { AgentSandbox } from "./durable-objects/agent-sandbox.js";
import type { RoutineWorkflowParams } from "./workflows/agent-routine.js";

export interface TriggerQueueMessage {
  source: "composio" | "routine" | "aws_eventbridge" | "manual";
  organizationId: string;
  targetAgentId: string;
  routineId?: string;
  eventType: string;
  toolkitSlug?: string;
  payload: Record<string, unknown>;
  // Stable across producer retries (e.g. composio_<webhook-id>); dedupes in AgentActorDO.
  idempotencyKey?: string;
  receivedAt: number;
}

export interface Env {
  ENVIRONMENT: string;
  DATABASE_URL?: string;
  HYPERDRIVE?: Hyperdrive;

  // WorkOS User Management (headless auth; source of truth for users, orgs and memberships).
  // All four are Worker secrets (`wrangler secret put`); locally in apps/cloud/.dev.vars.
  WORKOS_API_KEY?: string;
  WORKOS_CLIENT_ID?: string;
  /** Seals the session cookie (at least 32 characters). */
  WORKOS_COOKIE_PASSWORD?: string;
  /** Verifies POST /api/workos/webhooks signatures. */
  WORKOS_WEBHOOK_SECRET?: string;
  // Comma-separated web app origins: credentialed CORS, and the first one is where Google
  // sign-in redirects back to.
  WEB_ORIGIN?: string;
  // Per-IP limit on the auth send/verify endpoints (per Cloudflare location; IPv6 by /64)
  AUTH_RATE_LIMITER: RateLimit;
  // Per-email limits on code sends and failed verifications (global; one instance per email hash)
  AUTH_LIMITER: DurableObjectNamespace<AuthLimiterDO>;

  // Cloudflare AI Gateway ("mandate" — authenticated, mandatory for cloud inference)
  CF_ACCOUNT_ID?: string;
  CF_AI_GATEWAY_ID: string;
  CF_AIG_TOKEN?: string;
  ANTHROPIC_API_KEY?: string;
  /** Anthropic model id for the cloud Mastra agent, as routed by the AI Gateway (default claude-sonnet-5-5). */
  CLOUD_AGENT_MODEL?: string;

  // Composio (External SaaS Tools + Triggers)
  COMPOSIO_API_KEY?: string;
  COMPOSIO_WEBHOOK_SECRET?: string;

  // Local daemon dev token fallback
  DAEMON_DEVICE_TOKEN?: string;

  // Cloudflare Native Primitives
  AGENT_ACTOR: DurableObjectNamespace<AgentActorDO>;
  AGENT_ROUTINE_WORKFLOW: Workflow<RoutineWorkflowParams>;
  TRIGGERS_QUEUE: Queue<TriggerQueueMessage>;
  AGENT_STORAGE: R2Bucket;

  // Optional agent tool backends; each tool reports "... is not configured" when its binding is absent.
  /** One Linux sandbox (Cloudflare Container) per agent. */
  AGENT_SANDBOX?: DurableObjectNamespace<AgentSandbox>;
  /** Worker Loader: runs model-written JavaScript in throwaway Dynamic Workers. */
  LOADER?: WorkerLoader;
  /** Workers AI, used for embeddings through the `mandate` AI Gateway. */
  AI?: Ai;
  /** Vectorize index for per-agent vector memory (filtered by the `agentId` metadata index). */
  MEMORY_INDEX?: Vectorize;
  /** AI Search instance indexing the `agent-mesh-homes` R2 bucket. */
  HOME_SEARCH?: AiSearchInstance;
}
