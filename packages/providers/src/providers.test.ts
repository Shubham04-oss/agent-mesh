import { describe, expect, it } from "vitest";
import { getProviderAdapter } from "./index.js";

describe("@agent-mesh/providers", () => {
  it("builds Claude Code BYOS proxy command without leaking raw credentials", () => {
    const claude = getProviderAdapter("claude");
    const cmd = claude.buildCommand({
      cwd: "/home/agent",
      prompt: "Summarize PR blockers",
      supervised: false,
      proxy: {
        proxyBaseUrl: "http://127.0.0.1:4790",
        sessionToken: "sbx_test_token",
      },
    });

    expect(cmd.command).toBe("claude");
    expect(cmd.args).toContain("--output-format");
    expect(cmd.args).toContain("stream-json");
    expect(cmd.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:4790/anthropic");
    expect(cmd.env.ANTHROPIC_AUTH_TOKEN).toBe("sbx_test_token");
  });

  it("parses Codex thread and turn events", () => {
    const codex = getProviderAdapter("codex");
    const started = codex.parseLine(
      JSON.stringify({ type: "thread.started", thread_id: "thr_99" }),
    );
    expect(started).toEqual({
      type: "session.started",
      sessionId: "thr_99",
      provider: "codex",
    });
  });
});
