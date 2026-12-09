import { describe, expect, it } from "vitest";
import {
  MeshFrameSchema,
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

  it("creates an Eve-style portable agent home manifest with network MCP", () => {
    const manifest = createDefaultAgentHomeManifest({
      agentId: "agent_alice",
      displayName: "Alice Personal Agent",
      composioMcpUrl: "https://mcp.composio.dev/router/demo",
    });

    expect(manifest.agentMarkdown).toContain("Alice Personal Agent");
    expect(manifest.mcpConfig.mcpServers["agent-mesh-network"]).toBeDefined();
    expect(manifest.mcpConfig.mcpServers["composio-router"]?.url).toBe(
      "https://mcp.composio.dev/router/demo",
    );
  });
});
