import type {
  ProviderAdapter,
  ProviderCommandSpec,
  ProviderEvent,
  ProviderTurnInput,
} from "./types.js";

/**
 * Drives the official Gemini CLI in non-interactive JSON stream mode,
 * with host BYOS proxy base URL override support.
 */
export class GeminiCliAdapter implements ProviderAdapter {
  readonly kind = "gemini" as const;

  buildCommand(input: ProviderTurnInput): ProviderCommandSpec {
    const args = ["-p", input.prompt, "--output-format", "stream-json"];
    if (input.model) {
      args.push("--model", input.model);
    }
    if (input.supervised === false) {
      args.push("--yolo");
    }

    const env: Record<string, string> = { ...(input.extraEnv ?? {}) };
    if (input.proxy) {
      env.GOOGLE_GEMINI_BASE_URL = `${input.proxy.proxyBaseUrl.replace(/\/$/, "")}/gemini`;
      env.GEMINI_API_KEY = input.proxy.sessionToken;
    }

    return {
      command: "gemini",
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

    if (parsed.type === "message" && typeof parsed.content === "string") {
      return { type: "text.delta", text: parsed.content };
    }
    if (parsed.type === "result") {
      return {
        type: "turn.completed",
        output: typeof parsed.response === "string" ? parsed.response : "",
      };
    }
    if (parsed.type === "error") {
      return {
        type: "turn.failed",
        error: typeof parsed.message === "string" ? parsed.message : "Gemini turn failed",
      };
    }

    return null;
  }
}
