import { describe, expect, it, vi } from "vitest";
import type { Env } from "../env.js";
import { createMeshRequestContext } from "./context.js";
import {
  MEMORY_EMBEDDING_DIMENSIONS,
  MEMORY_EMBEDDING_MODEL,
  recallTool,
  rememberTool,
  sandboxExecTool,
  sandboxReadFileTool,
  sandboxWriteFileTool,
  searchDocumentsTool,
} from "./tools.js";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));

const filesCalls: Array<{ op: string; args: unknown[] }> = [];
vi.mock("@cloudflare/sandbox", () => ({
  Files: class {
    async mkdir(...args: unknown[]) {
      filesCalls.push({ op: "mkdir", args });
    }
    async writeFile(...args: unknown[]) {
      filesCalls.push({ op: "writeFile", args });
    }
    async readFile(...args: unknown[]) {
      filesCalls.push({ op: "readFile", args });
      return new Response("print('hi')");
    }
  },
}));

const SECRETS = {
  BETTER_AUTH_SECRET: "secret-better-auth",
  CF_AIG_TOKEN: "secret-aig-token",
  ANTHROPIC_API_KEY: "secret-anthropic",
  COMPOSIO_API_KEY: "secret-composio",
};

function baseEnv(overrides: Partial<Env> = {}): Env {
  return {
    ENVIRONMENT: "test",
    BETTER_AUTH_URL: "http://localhost:8787",
    CF_ACCOUNT_ID: "acct_test",
    CF_AI_GATEWAY_ID: "mandate",
    AGENT_ACTOR: {} as Env["AGENT_ACTOR"],
    AGENT_ROUTINE_WORKFLOW: {} as Env["AGENT_ROUTINE_WORKFLOW"],
    TRIGGERS_QUEUE: {} as Env["TRIGGERS_QUEUE"],
    AGENT_STORAGE: {} as Env["AGENT_STORAGE"],
    ...SECRETS,
    ...overrides,
  };
}

function ctx(
  env: Env,
  opts: { agentId?: string; hopDepth?: number; memoryBoundary?: "none" | "work_only" | "team_shared" } = {},
) {
  return {
    requestContext: createMeshRequestContext(env, {
      organizationId: "org-1",
      agentId: opts.agentId ?? "agent-alice",
      threadId: "thr-1",
      taskId: "task-1",
      userId: "user-alice",
      hopDepth: opts.hopDepth ?? 0,
      memoryBoundary: opts.memoryBoundary ?? "work_only",
    }),
  } as never;
}

function fakeSandboxNamespace() {
  const stub = {
    exec: vi.fn(async () => ({ exitCode: 0, output: "ok", truncated: false, timedOut: false })),
    readFile: vi.fn(async () => ({ content: "x", truncated: false })),
    writeFile: vi.fn(async () => undefined),
  };
  const ns = { getByName: vi.fn(() => stub) };
  return { ns: ns as unknown as Env["AGENT_SANDBOX"], getByName: ns.getByName, stub };
}

function fakeAi() {
  return {
    run: vi.fn(async () => ({ data: [new Array(MEMORY_EMBEDDING_DIMENSIONS).fill(0.1)] })),
  };
}

describe("sandbox tools", () => {
  it("addresses the sandbox by the trusted agentId, never by tool input", async () => {
    const { ns, getByName, stub } = fakeSandboxNamespace();
    const env = baseEnv({ AGENT_SANDBOX: ns });
    const res = await sandboxExecTool.execute!({ command: "echo hi", timeoutSeconds: 5 }, ctx(env));
    expect(res).toMatchObject({ ok: true, output: "ok" });
    expect(getByName).toHaveBeenCalledWith("agent-alice");
    expect(stub.exec).toHaveBeenCalledWith("echo hi", 5000);

    await sandboxWriteFileTool.execute!({ path: "src/main.py", content: "print(1)" }, ctx(env, { agentId: "agent-bob" }));
    expect(getByName).toHaveBeenLastCalledWith("agent-bob");
    expect(stub.writeFile).toHaveBeenCalledWith("src/main.py", "print(1)");
  });

  it("refuses every sandbox tool on teammate requests (hopDepth > 0)", async () => {
    const { ns, getByName } = fakeSandboxNamespace();
    const env = baseEnv({ AGENT_SANDBOX: ns });
    const peer = ctx(env, { hopDepth: 1 });
    for (const res of [
      await sandboxExecTool.execute!({ command: "id", timeoutSeconds: 5 }, peer),
      await sandboxReadFileTool.execute!({ path: "a.txt" }, peer),
      await sandboxWriteFileTool.execute!({ path: "a.txt", content: "x" }, peer),
    ]) {
      expect(res).toMatchObject({ ok: false });
      expect((res as { error: string }).error).toMatch(/owner/);
    }
    expect(getByName).not.toHaveBeenCalled();
  });

  it("rejects path traversal out of /workspace", async () => {
    const { ns, stub } = fakeSandboxNamespace();
    const res = await sandboxReadFileTool.execute!({ path: "../etc/passwd" }, ctx(baseEnv({ AGENT_SANDBOX: ns })));
    expect(res).toMatchObject({ ok: false });
    expect(stub.readFile).not.toHaveBeenCalled();
  });

  it("reports 'not configured' without the binding", async () => {
    const res = await sandboxExecTool.execute!({ command: "ls", timeoutSeconds: 5 }, ctx(baseEnv()));
    expect(res).toEqual({ ok: false, error: "Sandbox (AGENT_SANDBOX) is not configured" });
  });
});

describe("AgentSandbox Durable Object", () => {
  function fakeContainer() {
    const calls: Array<{ op: string; args: unknown[] }> = [];
    let running = false;
    const container = {
      get running() {
        return running;
      },
      images: { sandbox: "registry.cloudflare.com/acct/sandbox@sha256:abc" },
      start: (...args: unknown[]) => {
        calls.push({ op: "start", args });
        running = true;
      },
      exec: async (...args: unknown[]) => {
        calls.push({ op: "exec", args });
        const big = new TextEncoder().encode("x".repeat(40_000));
        return {
          stdout: new ReadableStream({
            start(c) {
              c.enqueue(big);
              c.close();
            },
          }),
          exitCode: Promise.resolve(0),
        };
      },
    };
    return { container, calls };
  }

  it("starts the container without env or internet, caps output, and passes no secrets", async () => {
    const { AgentSandbox, SANDBOX_MAX_OUTPUT_BYTES } = await import("../durable-objects/agent-sandbox.js");
    const { container, calls } = fakeContainer();
    const env = baseEnv();
    const sandbox = new AgentSandbox({ container } as never, env);

    const result = await sandbox.exec("cat big.txt", 999_999);
    expect(result.exitCode).toBe(0);
    expect(result.truncated).toBe(true);
    expect(result.output.length).toBe(SANDBOX_MAX_OUTPUT_BYTES);
    await sandbox.writeFile("dir/main.py", "print(1)");

    const start = calls.find((c) => c.op === "start")!.args[0] as Record<string, unknown>;
    expect(start).toEqual({ image: container.images.sandbox, enableInternet: false });
    const execOpts = calls.find((c) => c.op === "exec")!.args[1] as Record<string, unknown>;
    expect(execOpts.env).toBeUndefined();

    const everything = JSON.stringify([calls, filesCalls]);
    for (const secret of Object.values(SECRETS)) {
      expect(everything).not.toContain(secret);
    }
  });
});

describe("vector memory tools", () => {
  it("embeds through the mandate AI Gateway and scopes vectors to the agent namespace", async () => {
    const ai = fakeAi();
    const index = {
      upsert: vi.fn(async () => ({ mutationId: "m1" })),
      query: vi.fn(async () => ({
        count: 2,
        matches: [
          { id: "mem_1", score: 0.9, metadata: { agentId: "agent-alice", organizationId: "org-1", text: "Likes tea" } },
          // Would only appear if the namespace were ignored; must still be dropped.
          { id: "mem_x", score: 0.8, metadata: { agentId: "agent-bob", organizationId: "org-1", text: "Bob secret" } },
        ],
      })),
    };
    const env = baseEnv({ AI: ai as never, MEMORY_INDEX: index as never });

    const saved = await rememberTool.execute!({ text: "Likes tea" }, ctx(env));
    expect(saved).toMatchObject({ ok: true });
    expect(ai.run).toHaveBeenCalledWith(
      MEMORY_EMBEDDING_MODEL,
      { documents: ["Likes tea"] },
      { gateway: { id: "mandate" } },
    );
    const vector = (index.upsert.mock.calls[0] as unknown as [Array<Record<string, any>>])[0][0]!;
    expect(vector.namespace).toBe("agent-alice");
    expect(vector.metadata).toMatchObject({ agentId: "agent-alice", organizationId: "org-1", text: "Likes tea" });

    const recalled = await recallTool.execute!({ query: "drinks?", topK: 5 }, ctx(env));
    expect((index.query.mock.calls[0] as unknown[])[1]).toMatchObject({ namespace: "agent-alice", topK: 5 });
    expect(ai.run).toHaveBeenLastCalledWith(
      MEMORY_EMBEDDING_MODEL,
      { queries: ["drinks?"] },
      { gateway: { id: "mandate" } },
    );
    expect(recalled).toEqual({ ok: true, memories: [{ id: "mem_1", text: "Likes tea", score: 0.9 }] });
  });

  it("refuses remember on teammate requests and recall under memoryBoundary 'none'", async () => {
    const ai = fakeAi();
    const index = { upsert: vi.fn(), query: vi.fn() };
    const env = baseEnv({ AI: ai as never, MEMORY_INDEX: index as never });

    const peerWrite = await rememberTool.execute!({ text: "injected" }, ctx(env, { hopDepth: 1 }));
    expect(peerWrite).toMatchObject({ ok: false, error: expect.stringMatching(/peer/) });
    const blocked = await recallTool.execute!(
      { query: "anything", topK: 3 },
      ctx(env, { hopDepth: 1, memoryBoundary: "none" }),
    );
    expect(blocked).toMatchObject({ ok: false, error: expect.stringMatching(/memoryBoundary/) });
    expect(ai.run).not.toHaveBeenCalled();
    expect(index.upsert).not.toHaveBeenCalled();
    expect(index.query).not.toHaveBeenCalled();
  });

  it("reports 'not configured' without Workers AI or Vectorize", async () => {
    expect(await rememberTool.execute!({ text: "x" }, ctx(baseEnv()))).toEqual({
      ok: false,
      error: "Workers AI (AI) is not configured",
    });
    expect(
      await recallTool.execute!({ query: "x", topK: 1 }, ctx(baseEnv({ AI: fakeAi() as never }))),
    ).toEqual({ ok: false, error: "Vector memory (MEMORY_INDEX) is not configured" });
  });
});

describe("searchDocuments tool", () => {
  it("always filters to agents/<agentId>/home/ and drops anything outside it", async () => {
    const search = vi.fn(async () => ({
      search_query: "launch",
      chunks: [
        { id: "1", type: "text", score: 0.9, text: "Deploy Friday", item: { key: "agents/agent-alice/home/workspace/launch.md" } },
        { id: "2", type: "text", score: 0.8, text: "Bob's plan", item: { key: "agents/agent-bob/home/workspace/launch.md" } },
        { id: "3", type: "text", score: 0.7, text: "chat log", item: { key: "agents/agent-alice/threads/t1.jsonl" } },
      ],
    }));
    const env = baseEnv({ HOME_SEARCH: { search } as never });

    const res = await searchDocumentsTool.execute!({ query: "launch", maxResults: 5 }, ctx(env));
    expect(search).toHaveBeenCalledWith({
      query: "launch",
      ai_search_options: {
        retrieval: {
          max_num_results: 5,
          filters: { folder: { $gte: "agents/agent-alice/home", $lt: "agents/agent-alice/home0" } },
        },
      },
    });
    expect(res).toEqual({
      ok: true,
      results: [{ path: "workspace/launch.md", snippet: "Deploy Friday", score: 0.9 }],
    });
  });

  it("refuses under memoryBoundary 'none' and reports 'not configured' without the binding", async () => {
    const search = vi.fn();
    const blocked = await searchDocumentsTool.execute!(
      { query: "x", maxResults: 3 },
      ctx(baseEnv({ HOME_SEARCH: { search } as never }), { hopDepth: 1, memoryBoundary: "none" }),
    );
    expect(blocked).toMatchObject({ ok: false, error: expect.stringMatching(/memoryBoundary/) });
    expect(search).not.toHaveBeenCalled();

    expect(await searchDocumentsTool.execute!({ query: "x", maxResults: 3 }, ctx(baseEnv()))).toEqual({
      ok: false,
      error: "Document search (HOME_SEARCH) is not configured",
    });
  });
});
