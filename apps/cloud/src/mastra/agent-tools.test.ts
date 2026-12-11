import { afterEach, describe, expect, it, vi } from "vitest";
import { isAgentOwner } from "../agent-access.js";
import type { Env } from "../env.js";
import { createMeshRequestContext, requireMeshContext } from "./context.js";
import {
  MEMORY_EMBEDDING_DIMENSIONS,
  MEMORY_EMBEDDING_MODEL,
  recallTool,
  rememberTool,
  getThreadHistoryTool,
  runCodeTool,
  sandboxExecTool,
  triggerRoutineTool,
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
    AUTH_RATE_LIMITER: {} as Env["AUTH_RATE_LIMITER"],
    AUTH_LIMITER: {} as Env["AUTH_LIMITER"],
    AGENT_STORAGE: {} as Env["AGENT_STORAGE"],
    ...SECRETS,
    ...overrides,
  };
}

function ctx(
  env: Env,
  opts: {
    agentId?: string;
    hopDepth?: number;
    memoryBoundary?: "none" | "work_only" | "team_shared";
    /** Defaults to an owner chat turn when hopDepth is 0. */
    isOwnerTurn?: boolean;
    userId?: string | null;
  } = {},
) {
  const hopDepth = opts.hopDepth ?? 0;
  return {
    requestContext: createMeshRequestContext(env, {
      organizationId: "org-1",
      agentId: opts.agentId ?? "agent-alice",
      threadId: "thr-1",
      taskId: "task-1",
      userId: opts.userId === undefined ? "user-alice" : opts.userId,
      hopDepth,
      memoryBoundary: opts.memoryBoundary ?? "work_only",
      isOwnerTurn: opts.isOwnerTurn ?? hopDepth === 0,
    }),
  } as never;
}

/** What the routine workflow's cloud fallback builds: hopDepth 0, no user, never an owner turn. */
const routineFallback = (env: Env) => ctx(env, { userId: null, isOwnerTurn: false });

function fakeSandboxNamespace() {
  const stub = {
    exec: vi.fn(async () => ({ exitCode: 0, output: "ok", truncated: false, timedOut: false })),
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

describe("isAgentOwner (chat route's owner-turn decision)", () => {
  it("is true only for the owner of a personal agent", () => {
    const personal = { organizationId: "org-1", kind: "personal", ownerUserId: "user-alice" };
    expect(isAgentOwner(personal, "user-alice")).toBe(true);
    expect(isAgentOwner(personal, "user-bob")).toBe(false);
    expect(isAgentOwner(personal, null)).toBe(false);
    // Shared agents: every org member passes canAccessAgent, but nobody is their owner.
    expect(isAgentOwner({ organizationId: "org-1", kind: "system", ownerUserId: null }, "user-alice")).toBe(false);
    expect(isAgentOwner({ organizationId: "org-1", kind: "team", ownerUserId: "user-alice" }, "user-alice")).toBe(false);
    expect(isAgentOwner(undefined, "user-alice")).toBe(false);
  });
});

describe("owner turn flag", () => {
  it("is false unless the chat route sets it, and never true on a peer hop", () => {
    const base = {
      organizationId: "org-1",
      agentId: "agent-alice",
      threadId: "t",
      taskId: "k",
      userId: "user-alice",
      memoryBoundary: "work_only" as const,
    };
    const env = baseEnv();
    expect(requireMeshContext(createMeshRequestContext(env, { ...base, hopDepth: 0 })).isOwnerTurn).toBe(false);
    expect(
      requireMeshContext(createMeshRequestContext(env, { ...base, hopDepth: 0, isOwnerTurn: true })).isOwnerTurn,
    ).toBe(true);
    expect(
      requireMeshContext(createMeshRequestContext(env, { ...base, hopDepth: 1, isOwnerTurn: true })).isOwnerTurn,
    ).toBe(false);
  });
});

describe("cross-agent access", () => {
  // Bob's agent, on Bob's own owner turn, must not reach Alice's personal agent.
  const bobTurn = () => ctx(baseEnv(), { agentId: "agent-bob" });

  it("getThreadHistory refuses another agent's threads before touching storage", async () => {
    const res = await getThreadHistoryTool.execute!(
      { agentId: "agent-alice", threadId: "default-cloud-thread", limit: 20 },
      bobTurn(),
    );
    expect(res).toEqual({ ok: false, error: "Access denied: you can only read your own threads." });
  });

  it("triggerRoutine refuses another agent's id and any teammate request", async () => {
    const env = baseEnv({ AGENT_ROUTINE_WORKFLOW: { create: vi.fn() } as never });
    const input = { routineId: "r1", prompt: "summarize", offlinePolicy: "cloud_fallback" as const };
    const other = await triggerRoutineTool.execute!(
      { ...input, targetAgentId: "agent-alice" },
      ctx(env, { agentId: "agent-bob" }),
    );
    expect(other).toEqual({ ok: false, error: "Routine denied: you can only start your own routines." });
    const peer = await triggerRoutineTool.execute!(
      { ...input, targetAgentId: "agent-alice" },
      ctx(env, { agentId: "agent-alice", hopDepth: 1 }),
    );
    expect(peer).toMatchObject({ ok: false, error: expect.stringMatching(/teammate/) });
    expect((env.AGENT_ROUTINE_WORKFLOW as unknown as { create: ReturnType<typeof vi.fn> }).create).not.toHaveBeenCalled();
  });
});

describe("sandbox tools", () => {
  it("addresses the sandbox by the trusted agentId, never by tool input", async () => {
    const { ns, getByName, stub } = fakeSandboxNamespace();
    const env = baseEnv({ AGENT_SANDBOX: ns });
    const res = await sandboxExecTool.execute!({ command: "echo hi", timeoutSeconds: 5 }, ctx(env));
    expect(res).toMatchObject({ ok: true, output: "ok" });
    expect(getByName).toHaveBeenCalledWith("agent-alice");
    // Seconds, not milliseconds: AgentSandbox.exec clamps to 60 s.
    expect(stub.exec).toHaveBeenCalledWith("echo hi", 5);

    await sandboxWriteFileTool.execute!({ path: "src/main.py", content: "print(1)" }, ctx(env, { agentId: "agent-bob" }));
    expect(getByName).toHaveBeenLastCalledWith("agent-bob");
    expect(stub.writeFile).toHaveBeenCalledWith("src/main.py", "print(1)");
  });

  it("refuses every sandbox tool on non-owner turns (routine fallback, hopDepth 0)", async () => {
    const { ns, getByName } = fakeSandboxNamespace();
    const env = baseEnv({ AGENT_SANDBOX: ns, LOADER: { load: vi.fn() } as never });
    const turn = routineFallback(env);
    for (const res of [
      await sandboxExecTool.execute!({ command: "id", timeoutSeconds: 5 }, turn),
      await sandboxWriteFileTool.execute!({ path: "a.txt", content: "x" }, turn),
      await runCodeTool.execute!({ code: "return 1" }, turn),
    ]) {
      expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/owner/) });
    }
    expect(getByName).not.toHaveBeenCalled();
  });

  it("refuses every sandbox tool on teammate requests (hopDepth > 0)", async () => {
    const { ns, getByName } = fakeSandboxNamespace();
    const env = baseEnv({ AGENT_SANDBOX: ns });
    const peer = ctx(env, { hopDepth: 1 });
    for (const res of [
      await sandboxExecTool.execute!({ command: "id", timeoutSeconds: 5 }, peer),
      await sandboxWriteFileTool.execute!({ path: "a.txt", content: "x" }, peer),
    ]) {
      expect(res).toMatchObject({ ok: false });
      expect((res as { error: string }).error).toMatch(/owner/);
    }
    expect(getByName).not.toHaveBeenCalled();
  });

  it("rejects path traversal out of /workspace", async () => {
    const { ns, stub } = fakeSandboxNamespace();
    const res = await sandboxWriteFileTool.execute!(
      { path: "../etc/passwd", content: "x" },
      ctx(baseEnv({ AGENT_SANDBOX: ns })),
    );
    expect(res).toMatchObject({ ok: false });
    expect(stub.writeFile).not.toHaveBeenCalled();
  });

  it("reports 'not configured' without the binding", async () => {
    const res = await sandboxExecTool.execute!({ command: "ls", timeoutSeconds: 5 }, ctx(baseEnv()));
    expect(res).toEqual({ ok: false, error: "Sandbox (AGENT_SANDBOX) is not configured" });
  });
});

describe("AgentSandbox Durable Object", () => {
  function fakeContainer(initiallyRunning = false) {
    const calls: Array<{ op: string; args: unknown[] }> = [];
    let running = initiallyRunning;
    const container = {
      get running() {
        return running;
      },
      start: (...args: unknown[]) => {
        calls.push({ op: "start", args });
        running = true;
      },
      setInactivityTimeout: async (...args: unknown[]) => {
        calls.push({ op: "setInactivityTimeout", args });
      },
      exec: async (...args: unknown[]) => {
        calls.push({ op: "exec", args });
        const big = new TextEncoder().encode("x".repeat(40_000));
        return {
          pid: 42,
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
    const state = {
      container,
      blockConcurrencyWhile: async (fn: () => Promise<unknown>) => fn(),
    };
    return { state, calls };
  }

  it("starts the managed image with no env and no internet, keeps it alive, and caps output", async () => {
    const mod = await import("../durable-objects/agent-sandbox.js");
    const { state, calls } = fakeContainer();
    const sandbox = new mod.AgentSandbox(state as never, baseEnv());

    const result = await sandbox.exec("yes | head -c 40000", 999);
    expect(result).toMatchObject({ exitCode: 0, truncated: true, timedOut: false });
    expect(result.output.length).toBe(mod.SANDBOX_MAX_OUTPUT_BYTES);
    await sandbox.writeFile("dir/main.js", "console.log(1)");

    const start = calls.find((c) => c.op === "start")!.args[0];
    expect(start).toEqual({
      image: "cloudflare/debian-trixie",
      entrypoint: ["sleep", "infinity"],
      enableInternet: false,
    });
    expect(calls.filter((c) => c.op === "start")).toHaveLength(1);
    expect(calls.find((c) => c.op === "setInactivityTimeout")!.args).toEqual([
      mod.SANDBOX_INACTIVITY_TIMEOUT_MS,
    ]);

    const execs = calls.filter((c) => c.op === "exec");
    // Commands run under `timeout`, clamped to the 60 s maximum, so child processes stop too.
    expect(execs[1]!.args[0]).toEqual(["timeout", "--kill-after=5", "60", "bash", "-c", "yes | head -c 40000"]);
    // The file path is an argument, never part of the shell script.
    expect(execs[2]!.args[0]).toEqual([
      "sh",
      "-c",
      'mkdir -p -- "$(dirname -- "$1")" && cat > "$1"',
      "sh",
      "dir/main.js",
    ]);
    for (const e of execs) expect((e.args[1] as Record<string, unknown> | undefined)?.env).toBeUndefined();
  });

  it("sets the inactivity timeout again when a restarted Durable Object finds the container running", async () => {
    const { AgentSandbox } = await import("../durable-objects/agent-sandbox.js");
    const { state, calls } = fakeContainer(true);
    new AgentSandbox(state as never, baseEnv());
    await Promise.resolve();
    expect(calls.map((c) => c.op)).toEqual(["setInactivityTimeout"]);
  });

  it("never passes a Worker secret into the container", async () => {
    const { AgentSandbox } = await import("../durable-objects/agent-sandbox.js");
    const { state, calls } = fakeContainer();
    const sandbox = new AgentSandbox(state as never, baseEnv());
    await sandbox.exec("env", 5);
    await sandbox.writeFile("a.txt", "hello");
    const everything = JSON.stringify(calls);
    for (const secret of Object.values(SECRETS)) expect(everything).not.toContain(secret);
  });
});

describe("AgentSandbox output deadline", () => {
  /** exec #1 is `mkdir`; exec #2 is the command, whose stdout never closes (a background job holds it). */
  function hangingContainer(exitCode: Promise<number>) {
    const calls: unknown[][] = [];
    const cancel = vi.fn();
    let running = false;
    const container = {
      get running() {
        return running;
      },
      start: () => {
        running = true;
      },
      setInactivityTimeout: async () => undefined,
      exec: async (...args: unknown[]) => {
        calls.push(args);
        const argv = args[0] as string[];
        if (argv[0] === "timeout") {
          return {
            pid: 77,
            stdout: new ReadableStream({
              start(c) {
                c.enqueue(new TextEncoder().encode("started\n"));
              },
              cancel,
            }),
            exitCode,
          };
        }
        return { pid: 1, stdout: null, exitCode: Promise.resolve(0) };
      },
    };
    return {
      state: { container, blockConcurrencyWhile: async (fn: () => Promise<unknown>) => fn() },
      calls,
      cancel,
    };
  }

  afterEach(() => vi.useRealTimers());

  it("returns shortly after the command exits even if a background job keeps stdout open", async () => {
    vi.useFakeTimers();
    const { AgentSandbox, SANDBOX_EXIT_GRACE_MS } = await import("../durable-objects/agent-sandbox.js");
    const { state, calls, cancel } = hangingContainer(Promise.resolve(0));
    const pending = new AgentSandbox(state as never, baseEnv()).exec("node server.js &", 30);
    await vi.advanceTimersByTimeAsync(SANDBOX_EXIT_GRACE_MS);
    const result = await pending;

    expect(result).toMatchObject({ exitCode: 0, output: "started\n", stoppedBackgroundProcesses: true });
    expect(cancel).toHaveBeenCalled();
    // The leftover process group is killed (bash builtin kill, pid of `timeout` = group leader).
    expect(calls.at(-1)![0]).toEqual(["bash", "-c", 'kill -KILL -- "-$1" "$1"', "bash", "77"]);
  });

  it("gives up at timeout + 6 s when the process never exits", async () => {
    vi.useFakeTimers();
    const { AgentSandbox } = await import("../durable-objects/agent-sandbox.js");
    const { state, cancel } = hangingContainer(new Promise<number>(() => {}));
    let done = false;
    const pending = new AgentSandbox(state as never, baseEnv()).exec("sleep 999", 2).then((r) => {
      done = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(7_900);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    const result = await pending;
    expect(result).toMatchObject({ exitCode: null, timedOut: true, stoppedBackgroundProcesses: true });
    expect(cancel).toHaveBeenCalled();
  });
});

describe("runCode tool (Dynamic Worker)", () => {
  function fakeLoader(run: () => Promise<unknown>) {
    const load = vi.fn((_code: Record<string, unknown>) => ({ getEntrypoint: () => ({ run }) }));
    return { loader: { load } as unknown as Env["LOADER"], load };
  }

  it("loads the code with no env, no network, and a CPU limit, and returns the result", async () => {
    const { loader, load } = fakeLoader(async () => ({ result: "42", logs: ["hi"] }));
    const res = await runCodeTool.execute!({ code: "console.log('hi'); return 6 * 7;" }, ctx(baseEnv({ LOADER: loader })));
    expect(res).toEqual({ ok: true, result: "42", logs: ["hi"], truncated: false });

    const code = load.mock.calls[0]![0];
    expect(code.globalOutbound).toBeNull();
    expect(code.env).toBeUndefined();
    expect(code.limits).toEqual({ cpuMs: 1000 });
    expect((code.modules as Record<string, string>)["code.js"]).toContain("return 6 * 7;");
    expect(JSON.stringify(code)).not.toContain(SECRETS.ANTHROPIC_API_KEY);
  });

  it("caps the result and logs inside the isolate, before they cross RPC", async () => {
    const { loader, load } = fakeLoader(async () => ({ result: "", logs: [], truncated: false }));
    await runCodeTool.execute!(
      { code: "for (let i = 0; i < 1000; i++) console.log('y'.repeat(1000)); return 'x'.repeat(1e6);" },
      ctx(baseEnv({ LOADER: loader })),
    );
    // Run the generated module for real, with a stand-in for the workerd-only import.
    const source = (load.mock.calls[0]![0].modules as Record<string, string>)["code.js"]!.replace(
      'import { WorkerEntrypoint } from "cloudflare:workers";',
      "class WorkerEntrypoint {}",
    );
    const mod = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`);
    const out = await new mod.Code().run();
    expect(out.result.length).toBe(16 * 1024);
    expect(out.logs.join("").length).toBe(16 * 1024);
    expect(out.truncated).toBe(true);
  });

  it("returns errors from the code as a failed result", async () => {
    const { loader } = fakeLoader(async () => {
      throw new Error("ReferenceError: x is not defined");
    });
    const res = await runCodeTool.execute!({ code: "return x" }, ctx(baseEnv({ LOADER: loader })));
    expect(res).toEqual({ ok: false, error: "ReferenceError: x is not defined" });
  });

  it("refuses teammate requests and reports 'not configured' without the binding", async () => {
    const { loader, load } = fakeLoader(async () => ({ logs: [] }));
    const peer = await runCodeTool.execute!({ code: "return 1" }, ctx(baseEnv({ LOADER: loader }), { hopDepth: 1 }));
    expect(peer).toMatchObject({ ok: false, error: expect.stringMatching(/owner/) });
    expect(load).not.toHaveBeenCalled();
    expect(await runCodeTool.execute!({ code: "return 1" }, ctx(baseEnv()))).toEqual({
      ok: false,
      error: "Code runner (LOADER) is not configured",
    });
  });
});

describe("vector memory tools", () => {
  it("embeds through the mandate AI Gateway and scopes every query to the agentId metadata filter", async () => {
    const ai = fakeAi();
    const index = {
      upsert: vi.fn(async () => ({ mutationId: "m1" })),
      query: vi.fn(async () => ({
        count: 2,
        matches: [
          { id: "mem_1", score: 0.9, metadata: { agentId: "agent-alice", organizationId: "org-1", text: "Likes tea" } },
          // Would only appear if the filter were ignored; must still be dropped.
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
    expect(vector.namespace).toBeUndefined();
    expect(vector.metadata).toMatchObject({ agentId: "agent-alice", organizationId: "org-1", text: "Likes tea" });

    const recalled = await recallTool.execute!({ query: "drinks?", topK: 5 }, ctx(env));
    expect((index.query.mock.calls[0] as unknown[])[1]).toMatchObject({ filter: { agentId: "agent-alice" }, topK: 5 });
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
    expect(peerWrite).toMatchObject({ ok: false, error: expect.stringMatching(/owner/) });
    const blocked = await recallTool.execute!(
      { query: "anything", topK: 3 },
      ctx(env, { hopDepth: 1, memoryBoundary: "none" }),
    );
    expect(blocked).toMatchObject({ ok: false, error: expect.stringMatching(/memoryBoundary/) });
    expect(ai.run).not.toHaveBeenCalled();
    expect(index.upsert).not.toHaveBeenCalled();
    expect(index.query).not.toHaveBeenCalled();
  });

  it("lets peers recall only under team_shared, and refuses remember on routine-fallback turns", async () => {
    const ai = fakeAi();
    const index = { upsert: vi.fn(), query: vi.fn(async () => ({ count: 0, matches: [] })) };
    const env = baseEnv({ AI: ai as never, MEMORY_INDEX: index as never });

    const workOnly = await recallTool.execute!({ query: "q", topK: 3 }, ctx(env, { hopDepth: 1, memoryBoundary: "work_only" }));
    expect(workOnly).toMatchObject({ ok: false, error: expect.stringMatching(/team_shared/) });
    expect(index.query).not.toHaveBeenCalled();

    const shared = await recallTool.execute!({ query: "q", topK: 3 }, ctx(env, { hopDepth: 1, memoryBoundary: "team_shared" }));
    expect(shared).toEqual({ ok: true, memories: [] });

    const routine = await rememberTool.execute!({ text: "injected" }, routineFallback(env));
    expect(routine).toMatchObject({ ok: false, error: expect.stringMatching(/owner/) });
    expect(index.upsert).not.toHaveBeenCalled();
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

  it("refuses teammate requests unless memoryBoundary is team_shared", async () => {
    const search = vi.fn(async () => ({ search_query: "x", chunks: [] }));
    const env = baseEnv({ HOME_SEARCH: { search } as never });
    const workOnly = await searchDocumentsTool.execute!({ query: "x", maxResults: 3 }, ctx(env, { hopDepth: 1, memoryBoundary: "work_only" }));
    expect(workOnly).toMatchObject({ ok: false, error: expect.stringMatching(/team_shared/) });
    expect(search).not.toHaveBeenCalled();
    const shared = await searchDocumentsTool.execute!({ query: "x", maxResults: 3 }, ctx(env, { hopDepth: 1, memoryBoundary: "team_shared" }));
    expect(shared).toEqual({ ok: true, results: [] });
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
