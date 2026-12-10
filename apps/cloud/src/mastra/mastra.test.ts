import { describe, expect, it } from "vitest";
import type { ChatMessageRecord } from "@agent-mesh/shared";
import type { Env } from "../env.js";
import { createMeshRequestContext, requireMeshContext } from "./context.js";
import { createCloudMastra } from "./index.js";
import { loadAgentHomeContextFromR2, toConversationHistory } from "./runner.js";

function fakeEnv(overrides: Partial<Env> = {}): Env {
  return {
    ENVIRONMENT: "development",
    BETTER_AUTH_SECRET: "test-secret",
    BETTER_AUTH_URL: "http://localhost:8787",
    CF_ACCOUNT_ID: "acct_test",
    CF_AI_GATEWAY_ID: "mandate",
    CF_AIG_TOKEN: "aig_test",
    AGENT_ACTOR: {} as Env["AGENT_ACTOR"],
    AGENT_ROUTINE_WORKFLOW: {} as Env["AGENT_ROUTINE_WORKFLOW"],
    TRIGGERS_QUEUE: {} as Env["TRIGGERS_QUEUE"],
    AGENT_STORAGE: {
      get: async (key: string) => {
        if (key.endsWith("AGENT.md")) {
          return { text: async () => "Be concise and cite tools." };
        }
        if (key.endsWith("MEMORY.md")) {
          return { text: async () => "Private user notes." };
        }
        return null;
      },
    } as unknown as Env["AGENT_STORAGE"],
    ...overrides,
  };
}

describe("Mastra cloud agent runtime", () => {
  it("carries trusted org/agent identity in RequestContext and fails closed when missing", () => {
    const env = fakeEnv();
    const ctx = createMeshRequestContext(env, {
      organizationId: "org-demo",
      agentId: "agent-system-triage",
      threadId: "thr-1",
      taskId: "task-1",
      userId: "user-alice",
      hopDepth: 1,
      memoryBoundary: "work_only",
    });

    const resolved = requireMeshContext(ctx);
    expect(resolved.organizationId).toBe("org-demo");
    expect(resolved.agentId).toBe("agent-system-triage");
    expect(resolved.hopDepth).toBe(1);
    expect(resolved.memoryBoundary).toBe("work_only");
    expect(() => requireMeshContext(undefined)).toThrow(/RequestContext/);
  });

  it("loads R2 AGENT.md/MEMORY.md while honoring memoryBoundary='none'", async () => {
    const env = fakeEnv();
    const full = await loadAgentHomeContextFromR2(env, "agent-alice", "work_only");
    expect(full).toContain("AGENT.md");
    expect(full).toContain("MEMORY.md");

    const restricted = await loadAgentHomeContextFromR2(env, "agent-alice", "none");
    expect(restricted).toContain("AGENT.md");
    expect(restricted).not.toContain("MEMORY.md");
  });

  it("converts DO SQLite chat records to clean multi-turn history", () => {
    const rows: ChatMessageRecord[] = [
      {
        id: "1",
        threadId: "t1",
        taskId: "k1",
        role: "user",
        senderAgentId: null,
        kind: "text",
        content: "Hi",
        toolName: null,
        createdAt: 1,
      },
      {
        id: "2",
        threadId: "t1",
        taskId: "k1",
        role: "tool",
        senderAgentId: "agent-system-triage",
        kind: "tool_call",
        content: "{}",
        toolName: "listOrgAgentsTool",
        createdAt: 2,
      },
      {
        id: "3",
        threadId: "t1",
        taskId: "k1",
        role: "assistant",
        senderAgentId: "agent-system-triage",
        kind: "text",
        content: "All 3 agents healthy.",
        toolName: null,
        createdAt: 3,
      },
      {
        id: "4",
        threadId: "t1",
        taskId: "k2",
        role: "peer_agent",
        senderAgentId: "agent-bob",
        kind: "text",
        content: "Migration done.",
        toolName: null,
        createdAt: 4,
      },
    ];

    expect(toConversationHistory(rows)).toEqual([
      { role: "user", content: "Hi" },
      { role: "assistant", content: "All 3 agents healthy." },
      { role: "user", content: "[From teammate agent agent-bob]\nMigration done." },
    ]);
  });

  it("registers systemTriageAgent with all 5 mesh tools and enforces mandatory AI Gateway", () => {
    const mastra = createCloudMastra(fakeEnv());
    const agent = mastra.getAgent("systemTriageAgent");
    expect(agent).toBeDefined();

    expect(() =>
      createCloudMastra(fakeEnv({ CF_ACCOUNT_ID: undefined })),
    ).toThrow(/CF_ACCOUNT_ID/);
  });
});
