import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../env.js";
import { createMeshRequestContext } from "./context.js";
import { composioTool } from "./tools.js";

const m = vi.hoisted(() => ({
  policy: "external_actions" as string,
  tags: ["createHint"] as string[],
  approvals: [] as unknown[],
  execute: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("../composio/index.js", () => ({
  createComposio: (env: { COMPOSIO_API_KEY?: string }) =>
    env.COMPOSIO_API_KEY ? { tools: { getRawComposioToolBySlug: async () => ({ tags: m.tags }) } } : null,
  resolveAgentSession: async () => ({ execute: m.execute }),
}));

vi.mock("../tool-approvals.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../tool-approvals.js")>()),
  getApprovalPolicy: async () => m.policy,
  createPendingApproval: async (_env: unknown, approval: unknown) => {
    m.approvals.push(approval);
  },
}));

const env = { COMPOSIO_API_KEY: "secret-composio" } as unknown as Env;

function run(input: { toolSlug: string; arguments?: Record<string, unknown> }, hopDepth = 0, e = env) {
  const requestContext = createMeshRequestContext(e, {
    organizationId: "org-1",
    agentId: "agent-alice",
    threadId: "thr-1",
    taskId: "task-1",
    userId: "user-alice",
    hopDepth,
    memoryBoundary: "work_only",
  });
  return composioTool.execute!({ arguments: {}, ...input }, { requestContext } as never) as Promise<{
    ok: boolean;
    status?: string;
    approvalId?: string;
    data?: Record<string, unknown>;
    error?: string;
  }>;
}

describe("composioTool", () => {
  beforeEach(() => {
    m.policy = "external_actions";
    m.approvals.length = 0;
    m.execute = vi.fn(async () => ({ resultType: "completed", data: { ok: 1 }, error: null, logId: "log_1" }));
  });

  it("holds a call the policy gates: no execution, a waiting_for_approval result", async () => {
    m.tags = ["createHint"];
    const result = await run({ toolSlug: "GMAIL_SEND_EMAIL", arguments: { to: "bob@example.test" } });

    expect(result).toMatchObject({ ok: false, status: "waiting_for_approval" });
    expect(result.approvalId).toMatch(/^appr_tool_/);
    expect(m.execute).not.toHaveBeenCalled();
    expect(m.approvals).toEqual([
      expect.objectContaining({
        approvalId: result.approvalId,
        threadId: "thr-1",
        taskId: "task-1",
        payload: expect.objectContaining({ source: "cloud_agent", toolSlug: "GMAIL_SEND_EMAIL" }),
      }),
    ]);
  });

  it("runs a call the policy allows", async () => {
    m.tags = ["readOnlyHint"];
    const result = await run({ toolSlug: "GMAIL_FETCH_EMAILS", arguments: { max_results: 5 } });
    expect(result).toEqual({ ok: true, status: "completed", data: { ok: 1 } });
    expect(m.execute).toHaveBeenCalledWith("GMAIL_FETCH_EMAILS", { max_results: 5 });
    expect(m.approvals).toEqual([]);
  });

  it("runs external calls under the never policy", async () => {
    m.policy = "never";
    m.tags = ["destructiveHint"];
    expect(await run({ toolSlug: "GMAIL_DELETE_MESSAGE" })).toMatchObject({ ok: true });
    expect(m.execute).toHaveBeenCalledTimes(1);
  });

  it("refuses teammate requests and a missing Composio key without running anything", async () => {
    expect((await run({ toolSlug: "GMAIL_FETCH_EMAILS" }, 1)).error).toMatch(/teammate requests/);
    const noKey = { ...env, COMPOSIO_API_KEY: undefined } as Env;
    expect((await run({ toolSlug: "GMAIL_FETCH_EMAILS" }, 0, noKey)).error).toMatch(/not configured/);
    expect(m.execute).not.toHaveBeenCalled();
  });
});
