import { ClaudeCodeAdapter } from "./claude.js";
import { CodexAdapter } from "./codex.js";
import { GeminiCliAdapter } from "./gemini.js";
import type { ProviderAdapter, ProviderKind } from "./types.js";

export * from "./types.js";
export { ClaudeCodeAdapter } from "./claude.js";
export { CodexAdapter } from "./codex.js";
export { GeminiCliAdapter } from "./gemini.js";

const REGISTRY: Record<ProviderKind, ProviderAdapter> = {
  claude: new ClaudeCodeAdapter(),
  codex: new CodexAdapter(),
  gemini: new GeminiCliAdapter(),
};

export function getProviderAdapter(kind: ProviderKind): ProviderAdapter {
  return REGISTRY[kind];
}
