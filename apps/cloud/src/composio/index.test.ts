import { describe, expect, it } from "vitest";
import { ValidationError, type IncomingTriggerPayload } from "@composio/core";
import { buildTriggerQueueMessage, composioClientErrorStatus } from "./index.js";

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

describe("composioClientErrorStatus", () => {
  it("maps Composio input rejections to client errors and leaves server-side failures alone", () => {
    expect(composioClientErrorStatus(new ValidationError("bad input"))).toBe(400);
    expect(composioClientErrorStatus({ statusCode: 404 })).toBe(422); // unknown toolkit / trigger slug
    expect(composioClientErrorStatus({ status: 400 })).toBe(422); // raw API client error
    for (const code of [401, 403, 429, 500]) {
      expect(composioClientErrorStatus({ statusCode: code })).toBeUndefined(); // our key/quota/their outage
    }
    expect(composioClientErrorStatus(new Error("Network connection failed"))).toBeUndefined();
  });
});
