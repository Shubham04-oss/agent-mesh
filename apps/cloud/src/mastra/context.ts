import { RequestContext } from "@mastra/core/request-context";
import type { Env } from "../env.js";

/**
 * Typed per-request context passed into Mastra agents & tools.
 * Identity fields (`organizationId`, `agentId`, `userId`) are ALWAYS populated
 * by verified Worker middleware—never from LLM tool arguments.
 */
export type MeshMastraContextMap = {
  organizationId: string;
  agentId: string;
  threadId: string;
  taskId: string;
  userId: string | null;
  hopDepth: number;
  memoryBoundary: "none" | "work_only" | "team_shared";
  /**
   * True only when the agent's owner is chatting with it directly (set by the chat route after its
   * owner check). Routines, triggers, system/peer turns are never owner turns. Defaults to false.
   */
  isOwnerTurn?: boolean;
};

export type PeerTurnRunner = (input: {
  env: Env;
  organizationId: string;
  agentId: string;
  threadId: string;
  prompt: string;
  userId: string | null;
  taskId: string;
  hopDepth: number;
  memoryBoundary: "none" | "work_only" | "team_shared";
  incomingRole?: "user" | "peer_agent";
  senderAgentId?: string | null;
}) => Promise<{
  taskId: string;
  threadId: string;
  output: string;
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number };
}>;

export const ENV_RAW_KEY = "mesh.env";
export const PEER_RUNNER_RAW_KEY = "mesh.runPeerTurn";

export function createMeshRequestContext(
  env: Env,
  values: MeshMastraContextMap,
  runPeerTurn?: PeerTurnRunner,
): RequestContext<MeshMastraContextMap> {
  const ctx = new RequestContext<MeshMastraContextMap>();
  ctx.set("organizationId", values.organizationId);
  ctx.set("agentId", values.agentId);
  ctx.set("threadId", values.threadId);
  ctx.set("taskId", values.taskId);
  ctx.set("userId", values.userId);
  ctx.set("hopDepth", values.hopDepth);
  ctx.set("memoryBoundary", values.memoryBoundary);
  ctx.set("isOwnerTurn", values.isOwnerTurn === true);
  ctx.setRaw(ENV_RAW_KEY, env);
  if (runPeerTurn) {
    ctx.setRaw(PEER_RUNNER_RAW_KEY, runPeerTurn);
  }
  return ctx;
}

export function requireMeshContext(
  requestContext: RequestContext<any> | undefined,
): { env: Env; runPeerTurn?: PeerTurnRunner } & MeshMastraContextMap {
  if (!requestContext) {
    throw new Error("Missing Mastra RequestContext");
  }
  const env = requestContext.getRaw(ENV_RAW_KEY) as Env | undefined;
  const runPeerTurn = requestContext.getRaw(PEER_RUNNER_RAW_KEY) as PeerTurnRunner | undefined;
  const organizationId = requestContext.get("organizationId") as string | undefined;
  const agentId = requestContext.get("agentId") as string | undefined;
  const threadId = requestContext.get("threadId") as string | undefined;
  const taskId = requestContext.get("taskId") as string | undefined;
  const userId = (requestContext.get("userId") as string | null | undefined) ?? null;
  const hopDepth = (requestContext.get("hopDepth") as number | undefined) ?? 0;
  const memoryBoundary =
    (requestContext.get("memoryBoundary") as
      | "none"
      | "work_only"
      | "team_shared"
      | undefined) ?? "work_only";

  const isOwnerTurn = requestContext.get("isOwnerTurn") === true;

  if (!env || !organizationId || !agentId || !threadId || !taskId) {
    throw new Error("Incomplete Mastra RequestContext: missing env or identity fields");
  }

  return {
    env,
    runPeerTurn,
    organizationId,
    agentId,
    threadId,
    taskId,
    userId,
    hopDepth,
    memoryBoundary,
    // A peer hop is never the owner, whatever the flag says.
    isOwnerTurn: isOwnerTurn && hopDepth === 0,
  };
}
