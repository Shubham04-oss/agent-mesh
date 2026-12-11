import { describe, expect, it } from "vitest";
import type { ChatMessageRecord } from "@agent-mesh/shared";
import type { Env } from "../env.js";
import { createMeshRequestContext, requireMeshContext } from "./context.js";
import {
  listAgentHomeFiles,
  normalizeAgentHomePath,
  readAgentHomeFile,
  writeAgentHomeFile,
} from "./home.js";
import { buildSystemInstructions, createCloudMastra } from "./index.js";
import { loadAgentHomeContextFromR2, toConversationHistory } from "./runner.js";

function fakeEnv(overrides: Partial<Env> = {}): Env {
  const store = new Map<string, string>([
    ["agents/agent-alice/home/AGENT.md", "Be concise and cite tools."],
    ["agents/agent-alice/home/MEMORY.md", "Private user notes."],
  ]);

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
    AUTH_RATE_LIMITER: {} as Env["AUTH_RATE_LIMITER"],
    AUTH_LIMITER: {} as Env["AUTH_LIMITER"],
    AGENT_STORAGE: {
      get: async (key: string) => {
        const val = store.get(key);
        return val !== undefined ? { text: async () => val } : null;
      },
      head: async (key: string) => (store.has(key) ? { key } : null),
      put: async (key: string, value: string) => {
        store.set(key, value);
      },
      list: async ({ prefix = "" }: { prefix?: string } = {}) => ({
        objects: [...store.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .map(([key, val]) => ({ key, size: val.length, uploaded: new Date(0) })),
      }),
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
      {
        id: "5",
        threadId: "t1",
        taskId: "k1",
        role: "system",
        senderAgentId: "agent-system-triage",
        kind: "text",
        content: "Approval appr_tool_1 was rejected, so GMAIL_SEND_EMAIL did not run.",
        toolName: "GMAIL_SEND_EMAIL",
        createdAt: 5,
      },
    ];

    expect(toConversationHistory(rows)).toEqual([
      { role: "user", content: "Hi" },
      { role: "assistant", content: "All 3 agents healthy." },
      { role: "user", content: "[From teammate agent agent-bob]\nMigration done." },
      {
        role: "user",
        content: "[System notice]\nApproval appr_tool_1 was rejected, so GMAIL_SEND_EMAIL did not run.",
      },
    ]);
  });

  it("registers personal agent with mesh + R2 home tools and enforces mandatory AI Gateway", () => {
    const mastra = createCloudMastra(fakeEnv(), {
      agentId: "agent-alice",
      agentName: "Alice Personal Agent",
      agentKind: "personal",
    });
    const agent = mastra.getAgent("primaryAgent");
    expect(agent).toBeDefined();
    expect(mastra.getAgent("systemTriageAgent")).toBeDefined();

    expect(() =>
      createCloudMastra(fakeEnv({ CF_ACCOUNT_ID: undefined })),
    ).toThrow(/CF_ACCOUNT_ID/);
  });

  it("steers requestHumanApprovalTool by the agent's approval policy", () => {
    const always = buildSystemInstructions({ agentId: "a", approvalPolicy: "always" });
    const external = buildSystemInstructions({ agentId: "a", approvalPolicy: "external_actions" });
    const never = buildSystemInstructions({ agentId: "a", approvalPolicy: "never" });
    expect(new Set([always, external, never]).size).toBe(3);
    expect(always).toMatch(/before ANY action that changes anything/);
    expect(external).toMatch(/leaves the workspace/);
    expect(never).toMatch(/do NOT call `requestHumanApprovalTool`/);
    // Composio calls are gated by the server, so the model must not ask twice.
    expect(external).toMatch(/call that tool directly, never `requestHumanApprovalTool` first/);
    // No policy stored yet behaves like the default.
    expect(buildSystemInstructions({ agentId: "a" })).toBe(external);
  });

  it("enforces R2 home path safety, memoryBoundary, and peer write protection", async () => {
    const env = fakeEnv();

    expect(() => normalizeAgentHomePath("../other/MEMORY.md")).toThrow(/Unsafe/);
    expect(() => normalizeAgentHomePath("workspace/../../secret")).toThrow(/Unsafe/);
    expect(normalizeAgentHomePath("/workspace/notes.md")).toBe("workspace/notes.md");

    // memoryBoundary="none" hides MEMORY.md from both reads and listings
    const blockedRead = await readAgentHomeFile(env, "agent-alice", "MEMORY.md", "none");
    expect(blockedRead.found).toBe(false);
    expect(blockedRead.error).toMatch(/memoryBoundary/);
    const restrictedList = await listAgentHomeFiles(env, "agent-alice", "none");
    expect(restrictedList.map((f) => f.path)).toEqual(["AGENT.md"]);

    // Incoming peer calls (hopDepth > 0) cannot write to an agent's R2 home
    const peerWrite = await writeAgentHomeFile(
      env,
      "agent-alice",
      "MEMORY.md",
      "injected",
      1,
    );
    expect(peerWrite.ok).toBe(false);
    expect(peerWrite.error).toMatch(/peer/i);

    // Owner turn (hopDepth === 0) can save and read back persistent notes
    const ownerWrite = await writeAgentHomeFile(
      env,
      "agent-alice",
      "workspace/launch.md",
      "# Launch\nDeploy to Cloudflare.",
      0,
    );
    expect(ownerWrite.ok).toBe(true);
    const readBack = await readAgentHomeFile(
      env,
      "agent-alice",
      "workspace/launch.md",
      "work_only",
    );
    expect(readBack.found).toBe(true);
    expect(readBack.content).toContain("Deploy to Cloudflare.");
  });
});
