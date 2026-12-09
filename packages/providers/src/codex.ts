import type {
  ProviderAdapter,
  ProviderCommandSpec,
  ProviderEvent,
  ProviderTurnInput,
} from "./types.js";

/**
 * Drives the official OpenAI Codex CLI (`codex exec --json` / `codex app-server`),
 * matching T3 Code's structured JSON stdio pattern with host BYOS proxy support.
 */
export class CodexAdapter implements ProviderAdapter {
  readonly kind = "codex" as const;

  buildCommand(input: ProviderTurnInput): ProviderCommandSpec {
    const args = ["exec", "--json", "--cd", input.cwd];
    if (input.model) {
      args.push("--model", input.model);
    }
    if (input.supervised === false) {
      args.push("--full-auto");
    }
    args.push(input.prompt);

    const env: Record<string, string> = { ...(input.extraEnv ?? {}) };
    if (input.proxy) {
      env.OPENAI_BASE_URL = `${input.proxy.proxyBaseUrl.replace(/\/$/, "")}/openai`;
      env.OPENAI_API_KEY = input.proxy.sessionToken;
    }

    return {
      command: "codex",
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
    if (eventType === "thread.started" && typeof parsed.thread_id === "string") {
      return {
        type: "session.started",
        sessionId: parsed.thread_id,
        provider: "codex",
      };
    }

    if (eventType === "item.completed" && typeof parsed.item === "object" && parsed.item !== null) {
      const item = parsed.item as { type?: string; text?: string };
      if (item.type === "agent_message" && typeof item.text === "string") {
        return { type: "text.delta", text: item.text };
      }
    }

    if (eventType === "turn.completed") {
      return {
        type: "turn.completed",
        output: typeof parsed.output === "string" ? parsed.output : "",
      };
    }

    if (eventType === "error" || eventType === "turn.failed") {
      return {
        type: "turn.failed",
        error: typeof parsed.message === "string" ? parsed.message : "Codex turn failed",
      };
    }

    return null;
  }
}
