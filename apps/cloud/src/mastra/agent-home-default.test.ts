import { describe, expect, it } from "vitest";
import type { Env } from "../env.js";
import {
  DEFAULT_AGENT_MARKDOWN,
  ensureDefaultAgentHomeInR2,
  isLegacyDefaultAgentMarkdown,
  legacyDefaultAgentMarkdown,
  loadAgentHomeContextFromR2,
} from "./home.js";
import { buildSystemInstructions } from "./index.js";

function memoryStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  const storage = {
    get: async (key: string) => (store.has(key) ? { text: async () => store.get(key)! } : null),
    head: async (key: string) => (store.has(key) ? { key } : null),
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
  } as unknown as Env["AGENT_STORAGE"];
  return { store, env: { AGENT_STORAGE: storage } };
}

const AGENT = { agentId: "agent_1", displayName: "Ada's agent", kind: "personal" };
const KEY = "agents/agent_1/home/AGENT.md";

describe("default AGENT.md", () => {
  it("no longer names the agent or sets an approval rule", () => {
    expect(DEFAULT_AGENT_MARKDOWN).not.toMatch(/requestHumanApprovalTool/);
    expect(DEFAULT_AGENT_MARKDOWN).not.toMatch(/You are \*\*/);
  });

  it("recognises the legacy default under any name it was seeded with, and nothing else", () => {
    const legacy = legacyDefaultAgentMarkdown(AGENT);
    expect(isLegacyDefaultAgentMarkdown(legacy, "agent_1")).toBe(true);
    expect(isLegacyDefaultAgentMarkdown(legacyDefaultAgentMarkdown({ ...AGENT, displayName: "Old name" }), "agent_1")).toBe(true);
    expect(isLegacyDefaultAgentMarkdown(`${legacy}\n- Prefer Slack.`, "agent_1")).toBe(false);
    expect(isLegacyDefaultAgentMarkdown(legacy, "agent_2")).toBe(false);
    expect(isLegacyDefaultAgentMarkdown(DEFAULT_AGENT_MARKDOWN, "agent_1")).toBe(false);
  });

  it("repairs an untouched legacy AGENT.md and leaves an edited one alone", async () => {
    const legacy = memoryStorage({ [KEY]: legacyDefaultAgentMarkdown({ ...AGENT, displayName: "Before rename" }) });
    await ensureDefaultAgentHomeInR2(legacy.env, { ...AGENT, displayName: "Nova" });
    expect(legacy.store.get(KEY)).toBe(DEFAULT_AGENT_MARKDOWN);

    const edited = `${legacyDefaultAgentMarkdown(AGENT)}\n- Prefer Slack.`;
    const custom = memoryStorage({ [KEY]: edited });
    await ensureDefaultAgentHomeInR2(custom.env, AGENT);
    expect(custom.store.get(KEY)).toBe(edited);
  });

  it("seeds the new default into an empty home", async () => {
    const empty = memoryStorage();
    await ensureDefaultAgentHomeInR2(empty.env, AGENT);
    expect(empty.store.get(KEY)).toBe(DEFAULT_AGENT_MARKDOWN);
  });
});

describe("system instructions with AGENT.md", () => {
  it("never contradict the approval policy or the agent's name", async () => {
    const { env } = memoryStorage();
    await ensureDefaultAgentHomeInR2(env, AGENT);
    const extraInstructions = await loadAgentHomeContextFromR2(env, "agent_1", "none");
    expect(extraInstructions).toContain("Agent notes");

    const never = buildSystemInstructions({ agentId: "agent_1", agentName: "Nova", agentKind: "personal", approvalPolicy: "never", extraInstructions });
    expect(never).toMatch(/do NOT call `requestHumanApprovalTool`/);
    expect(never).not.toMatch(/ALWAYS call `requestHumanApprovalTool`|Always call `requestHumanApprovalTool`/);
    expect(never).not.toContain("Ada's agent");
    expect(never).toContain("You are **Nova**");

    // The policy comes after the home files, so it has the last word.
    for (const policy of ["always", "external_actions", "never"] as const) {
      const text = buildSystemInstructions({ agentId: "agent_1", approvalPolicy: policy, extraInstructions });
      expect(text.indexOf("APPROVAL POLICY")).toBeGreaterThan(text.indexOf("Agent notes"));
    }
  });
});
