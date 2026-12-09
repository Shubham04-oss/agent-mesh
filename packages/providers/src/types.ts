export type ProviderKind = "claude" | "codex" | "gemini";

export interface ByosProxyConfig {
  /**
   * Local host daemon reverse-proxy URL (e.g. http://127.0.0.1:4790 or vsock bridge).
   * Raw user OAuth tokens / API keys remain on the host and never enter the microVM.
   */
  proxyBaseUrl: string;
  /** Opaque per-session token swapped by the host proxy for real upstream credentials. */
  sessionToken: string;
}

export interface ProviderTurnInput {
  sessionId?: string;
  cwd: string;
  prompt: string;
  model?: string;
  mcpConfigPath?: string;
  supervised?: boolean;
  proxy?: ByosProxyConfig;
  extraEnv?: Record<string, string>;
}

export type ProviderEvent =
  | { type: "session.started"; sessionId: string; provider: ProviderKind }
  | { type: "text.delta"; text: string }
  | { type: "tool.call"; toolName: string; input: unknown }
  | { type: "tool.result"; toolName: string; output: string }
  | { type: "approval.needed"; action: string; reason: string; payload?: Record<string, unknown> }
  | { type: "rate_limited"; retryAfterSeconds?: number; message: string }
  | { type: "turn.completed"; output: string }
  | { type: "turn.failed"; error: string };

export interface ProviderCommandSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
  stdinPayload?: string;
}

/**
 * T3 Code-inspired ProviderAdapter interface.
 * Translates canonical turns into each official BYOS CLI's native structured stdio protocol.
 */
export interface ProviderAdapter {
  readonly kind: ProviderKind;
  buildCommand(input: ProviderTurnInput): ProviderCommandSpec;
  parseLine(line: string): ProviderEvent | null;
}
