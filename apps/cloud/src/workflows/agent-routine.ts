import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import type { OfflinePolicy, TaskDispatchFrame } from "@agent-mesh/shared";
import type { Env } from "../env.js";
import { runMastraTurn } from "../mastra/runner.js";

export interface RoutineWorkflowParams {
  routineId: string;
  organizationId: string;
  agentId: string;
  prompt: string;
  offlinePolicy: OfflinePolicy;
  provider?: "claude" | "codex" | "gemini" | "mastra";
  waitForPeerCorrelationId?: string;
}

/**
 * Durable cloud-owned routine & multi-agent handoff workflow (Cloudflare Workflows).
 * Survives across hours/days while waiting for offline local BYOS daemons,
 * teammate agent replies, or human approvals.
 */
export class AgentRoutineWorkflow extends WorkflowEntrypoint<
  Env,
  RoutineWorkflowParams
> {
  override async run(
    event: WorkflowEvent<RoutineWorkflowParams>,
    step: WorkflowStep,
  ) {
    const { routineId, agentId, prompt, offlinePolicy, provider } = event.payload;

    const dispatchResult = await step.do("dispatch-to-agent-actor", async () => {
      const actorId = this.env.AGENT_ACTOR.idFromName(agentId);
      const actor = this.env.AGENT_ACTOR.get(actorId);

      const frame: TaskDispatchFrame = {
        type: "task.dispatch",
        taskId: `routine_${routineId}_${Date.now()}`,
        threadId: `routine_thread_${routineId}`,
        agentId,
        hopDepth: 0,
        idempotencyKey: `routine_${routineId}_${event.instanceId}`,
        prompt,
        provider: provider ?? "claude",
      };

      const result = await actor.dispatchTask(frame);
      return {
        delivered: result.delivered,
        queued: result.queued,
      };
    });

    if (!dispatchResult.delivered && offlinePolicy === "cloud_fallback") {
      const fallbackOutput = await step.do("mastra-cloud-fallback", async () => {
        const res = await runMastraTurn({
          env: this.env,
          organizationId: event.payload.organizationId,
          agentId,
          threadId: `routine_thread_${routineId}`,
          prompt: `Local agent ${agentId} is offline. Execute cloud fallback for routine:\n${prompt}`,
          userId: null,
        });
        return res.output;
      });

      return {
        mode: "cloud_fallback",
        routineId,
        agentId,
        output: fallbackOutput,
      };
    }

    if (event.payload.waitForPeerCorrelationId) {
      const reply = await step.waitForEvent<{ answer: string }>(
        "wait-for-peer-reply",
        {
          type: `peer-reply-${event.payload.waitForPeerCorrelationId}`,
          timeout: "6 hours",
        },
      );
      return {
        mode: "peer_completed",
        routineId,
        agentId,
        reply: reply.payload,
      };
    }

    return {
      mode: dispatchResult.delivered ? "delivered_local" : "queued_offline",
      routineId,
      agentId,
    };
  }
}
