import type {
  ProviderAdapter,
  ProviderCommandSpec,
  ProviderEvent,
  ProviderTurnInput,
} from "./types.js";

/**
 * Drives the official Claude Code CLI via structured JSON streaming
 * (`--output-format stream-json`), optionally routed through the host BYOS proxy.
 */
export class ClaudeCodeAdapter implements ProviderAdapter {
  readonly kind = "claude" as const;

  buildCommand(input: ProviderTurnInput): ProviderCommandSpec {
    const args = [
      "-p",
      input.prompt,
      "--output-format",
      "stream-json",
      "--verbose",
    ];

    if (input.sessionId) {
      args.push("--resume", input.sessionId);
    }
    if (input.model) {
      args.push("--model", input.model);
    }
    if (input.mcpConfigPath) {
      args.push("--mcp-config", input.mcpConfigPath);
    }
    if (input.supervised === false) {
      // Safe ONLY when executing inside an isolated per-agent microVM!
      args.push("--dangerously-skip-permissions");
    }

    const env: Record<string, string> = { ...(input.extraEnv ?? {}) };
    if (input.proxy) {
      env.ANTHROPIC_BASE_URL = `${input.proxy.proxyBaseUrl.replace(/\/$/, "")}/anthropic`;
      env.ANTHROPIC_AUTH_TOKEN = input.proxy.sessionToken;
    }

    return {
      command: "claude",
      args,
      env,
    };
  }

  parseLine(line: string): ProviderEvent | null {
    const trimmed = line.trim();
    if (!trimmed) return null;

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return { type: "text.delta", text: trimmed };
    }

    const eventType = parsed.type;
    if (eventType === "system" && typeof parsed.session_id === "string") {
      return {
        type: "session.started",
        sessionId: parsed.session_id,
        provider: "claude",
      };
    }

    if (eventType === "assistant" && typeof parsed.message === "object" && parsed.message !== null) {
      const msg = parsed.message as { content?: Array<{ type?: string; text?: string; name?: string; input?: unknown }> };
      const firstBlock = msg.content?.[0];
      if (firstBlock?.type === "text" && typeof firstBlock.text === "string") {
        return { type: "text.delta", text: firstBlock.text };
      }
      if (firstBlock?.type === "tool_use" && typeof firstBlock.name === "string") {
        return { type: "tool.call", toolName: firstBlock.name, input: firstBlock.input };
      }
    }

    if (eventType === "result") {
      if (parsed.is_error === true) {
        return {
          type: "turn.failed",
          error: typeof parsed.result === "string" ? parsed.result : "Claude turn failed",
        };
      }
      return {
        type: "turn.completed",
        output: typeof parsed.result === "string" ? parsed.result : "",
      };
    }

    return null;
  }
}
