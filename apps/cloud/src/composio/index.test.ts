import { describe, expect, it } from "vitest";
import type { IncomingTriggerPayload } from "@composio/core";
import { buildTriggerQueueMessage } from "./index.js";

const event: IncomingTriggerPayload = {
  id: "ti_nano",
  uuid: "ti-uuid",
  triggerSlug: "GITHUB_COMMIT_EVENT",
  toolkitSlug: "GITHUB",
  userId: "agent-attacker-chosen",
  payload: { sha: "abc" },
  originalPayload: { sha: "abc" },
  metadata: {
    id: "ti_nano",
    uuid: "ti-uuid",
    toolkitSlug: "GITHUB",
    triggerSlug: "GITHUB_COMMIT_EVENT",
    triggerConfig: {},
    connectedAccount: {
      id: "ca_1",
      uuid: "ca-uuid",
      authConfigId: "",
      authConfigUUID: "",
      userId: "agent-attacker-chosen",
      status: "ACTIVE",
    },
  },
};

describe("buildTriggerQueueMessage", () => {
  it("routes from the subscription row, never from the payload", () => {
    const msg = buildTriggerQueueMessage(
      { organizationId: "org_1", targetAgentId: "agent_1", routineId: "rt_1" },
      event,
      "msg_123",
      42,
    );
    expect(msg).toEqual({
      source: "composio",
      organizationId: "org_1",
      targetAgentId: "agent_1",
      routineId: "rt_1",
      eventType: "GITHUB_COMMIT_EVENT",
      toolkitSlug: "GITHUB",
      payload: { sha: "abc" },
      idempotencyKey: "composio_msg_123",
      receivedAt: 42,
    });
  });

  it("defaults a missing payload to {} and omits a null routineId", () => {
    const msg = buildTriggerQueueMessage(
      { organizationId: "org_1", targetAgentId: "agent_1", routineId: null },
      { ...event, payload: undefined },
      "msg_9",
    );
    expect(msg.payload).toEqual({});
    expect(msg).not.toHaveProperty("routineId");
    expect(msg.idempotencyKey).toBe("composio_msg_9");
  });
});
