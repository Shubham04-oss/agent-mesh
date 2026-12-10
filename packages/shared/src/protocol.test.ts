import { describe, expect, it } from "vitest";
import {
  AgentMcpManifestSchema,
  ChatMessageRecordSchema,
  MAX_DELEGATION_HOP_DEPTH,
  MemoryBoundarySchema,
  MeshFrameSchema,
  PeerAskFrameSchema,
  TeamKindSchema,
  createDefaultAgentHomeManifest,
} from "./index.js";

describe("@agent-mesh/shared", () => {
  it("validates task dispatch protocol frames", () => {
    const parsed = MeshFrameSchema.parse({
      type: "task.dispatch",
      taskId: "task_123",
      threadId: "thread_456",
      agentId: "agent_alice",
      prompt: "Ask Bob's agent for API schema status",
      provider: "claude",
    });

    expect(parsed.type).toBe("task.dispatch");
    if (parsed.type === "task.dispatch") {
      expect(parsed.provider).toBe("claude");
    }
  });

  it("validates unified team kinds, memory boundaries, and DO chat records", () => {
    expect(TeamKindSchema.parse("agentic")).toBe("agentic");
    expect(MemoryBoundarySchema.parse("work_only")).toBe("work_only");
    const msg = ChatMessageRecordSchema.parse({
      id: "msg_1",
      threadId: "thread_1",
      taskId: "task_1",
      role: "peer_agent",
      senderAgentId: "agent_bob",
      kind: "text",
      content: "API schema is green on main.",
      toolName: null,
      createdAt: 1765310000000,
    });
    expect(msg.role).toBe("peer_agent");
  });

  it("rejects peer delegations that exceed MAX_DELEGATION_HOP_DEPTH", () => {
    const res = PeerAskFrameSchema.safeParse({
      type: "peer.ask",
      correlationId: "corr_loop",
      fromAgentId: "agent_a",
      toAgentId: "agent_b",
      hopDepth: MAX_DELEGATION_HOP_DEPTH + 1,
      question: "Infinite loop test",
    });
    expect(res.success).toBe(false);
  });

  it("creates an Eve-style portable agent home manifest with network MCP", () => {
    const manifest = createDefaultAgentHomeManifest({
      agentId: "agent_alice",
      displayName: "Alice Personal Agent",
      composioProxyUrl: "http://127.0.0.1:4790/composio/mcp",
    });

    expect(manifest.agentMarkdown).toContain("Alice Personal Agent");
    expect(manifest.mcpConfig.mcpServers["agent-mesh-network"]).toBeDefined();
    expect(manifest.mcpConfig.mcpServers["composio-router"]).toEqual({
      type: "http",
      url: "http://127.0.0.1:4790/composio/mcp",
      headers: { Authorization: "Bearer ${AGENT_MESH_SANDBOX_TOKEN}" },
    });
    expect(AgentMcpManifestSchema.parse(manifest.mcpConfig)).toEqual(manifest.mcpConfig);
  });
});
