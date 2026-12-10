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
};

export const ENV_RAW_KEY = "mesh.env";

export function createMeshRequestContext(
  env: Env,
  values: MeshMastraContextMap,
): RequestContext<MeshMastraContextMap> {
  const ctx = new RequestContext<MeshMastraContextMap>();
  ctx.set("organizationId", values.organizationId);
  ctx.set("agentId", values.agentId);
  ctx.set("threadId", values.threadId);
  ctx.set("taskId", values.taskId);
  ctx.set("userId", values.userId);
  ctx.set("hopDepth", values.hopDepth);
  ctx.set("memoryBoundary", values.memoryBoundary);
  ctx.setRaw(ENV_RAW_KEY, env);
  return ctx;
}

export function requireMeshContext(
  requestContext: RequestContext<any> | undefined,
): { env: Env } & MeshMastraContextMap {
  if (!requestContext) {
    throw new Error("Missing Mastra RequestContext");
  }
  const env = requestContext.getRaw(ENV_RAW_KEY) as Env | undefined;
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

  if (!env || !organizationId || !agentId || !threadId || !taskId) {
    throw new Error("Incomplete Mastra RequestContext: missing env or identity fields");
  }

  return {
    env,
    organizationId,
    agentId,
    threadId,
    taskId,
    userId,
    hopDepth,
    memoryBoundary,
  };
}
