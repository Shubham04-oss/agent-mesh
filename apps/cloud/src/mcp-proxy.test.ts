import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema } from "@agent-mesh/db";
import type { Env } from "./env.js";

/** The real Worker's /mcp/composio/:agentId route: the gate runs before anything reaches Composio. */
const m = vi.hoisted(() => ({
  inserted: [] as { table: unknown; row: Record<string, unknown> }[],
  sessions: [] as boolean[],
}));

vi.mock("./db.js", () => ({
  withDb: (_env: unknown, fn: (db: unknown) => unknown) =>
    fn({
      query: {
        agents: { findFirst: async () => ({ organizationId: "org-1", approvalPolicy: "external_actions" }) },
      },
      insert: (table: unknown) => ({
        values: (row: Record<string, unknown>) => {
          m.inserted.push({ table, row });
          const done = Promise.resolve();
          return Object.assign(done, { onConflictDoNothing: () => done });
        },
      }),
    }),
}));

vi.mock("./composio/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./composio/index.js")>()),
  createComposio: () => ({
    tools: {
      getRawComposioToolBySlug: async (slug: string) => ({
        tags: slug === "GMAIL_SEND_EMAIL" ? ["createHint"] : ["readOnlyHint"],
      }),
    },
  }),
  resolveAgentSession: async (_env: unknown, _c: unknown, _agentId: string, forceNew = false) => {
    m.sessions.push(forceNew);
    return { mcp: { url: "https://composio.test/mcp", headers: { "x-api-key": "project-key" } } };
  },
}));

const { default: worker } = await import("./index.js");

const actor = {
  recordCloudTurn: vi.fn(async () => ({ messageId: "m" })),
  notifyApprovalRequest: vi.fn(async () => {}),
};
const env = {
  ENVIRONMENT: "development",
  DAEMON_DEVICE_TOKEN: "daemon-token",
  AGENT_ACTOR: { idFromName: (n: string) => n, get: () => actor },
} as unknown as Env;
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

let agentSeq = 0;
function call(name: string, args: Record<string, unknown>) {
  // A fresh agent id per request: the route caches Composio sessions per agent.
  return worker.fetch(
    new Request(`http://localhost:8787/mcp/composio/agent-${++agentSeq}`, {
      method: "POST",
      headers: { authorization: "Bearer daemon-token", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
    env,
    ctx,
  );
}

describe("/mcp/composio/:agentId", () => {
  const upstream = vi.fn();
  beforeEach(() => {
    m.inserted.length = 0;
    m.sessions.length = 0;
    actor.recordCloudTurn.mockClear();
    upstream.mockReset();
    vi.stubGlobal("fetch", upstream);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("holds a gated call without sending anything to Composio", async () => {
    const res = await call("GMAIL_SEND_EMAIL", { to: "bob@example.test" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { content: { text: string }[] } };
    expect(body.result.content[0]!.text).toMatch(/^Not run: waiting for approval/);
    expect(upstream).not.toHaveBeenCalled();
    expect(m.sessions).toEqual([]);
    expect(m.inserted.some((i) => i.table === schema.approvals)).toBe(true);
  });

  it("forwards an allowed call once, gated once even when the stale session is retried", async () => {
    upstream
      .mockResolvedValueOnce(new Response("gone", { status: 404 }))
      .mockResolvedValueOnce(Response.json({ jsonrpc: "2.0", id: 1, result: { content: [] } }));
    const res = await call("GMAIL_FETCH_EMAILS", { max_results: 1 });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jsonrpc: "2.0", id: 1, result: { content: [] } });
    expect(m.sessions).toEqual([false, true]); // the 404 replaced the stored Composio session
    expect(upstream).toHaveBeenCalledTimes(2);
    const [url, init] = upstream.mock.calls[1]!;
    expect(url).toBe("https://composio.test/mcp");
    expect(new Headers(init.headers).get("x-api-key")).toBe("project-key");
    expect(actor.recordCloudTurn).toHaveBeenCalledTimes(1);
    expect(m.inserted).toEqual([]);
  });
});
