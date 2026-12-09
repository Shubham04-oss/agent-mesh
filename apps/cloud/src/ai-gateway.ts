import type { Env } from "./env.js";

export type AiGatewayProvider =
  | "anthropic"
  | "openai"
  | "google-ai-studio"
  | "aws-bedrock"
  | "google-vertex-ai"
  | "compat";

/**
 * Strictly resolves the Cloudflare AI Gateway base URL (default gateway: `mandate`).
 * Throws if `CF_ACCOUNT_ID` or `CF_AI_GATEWAY_ID` is missing so cloud inference
 * never silently bypasses Cloudflare AI Gateway observability, caching, and rate limits.
 */
export function resolveAiGatewayUrl(
  env: Pick<Env, "CF_ACCOUNT_ID" | "CF_AI_GATEWAY_ID">,
  provider: AiGatewayProvider,
): string {
  const accountId = env.CF_ACCOUNT_ID?.trim();
  const gatewayId = env.CF_AI_GATEWAY_ID?.trim();

  if (!accountId) {
    throw new Error(
      "Cloudflare AI Gateway is mandatory: set CF_ACCOUNT_ID in Worker secrets or .dev.vars",
    );
  }
  if (!gatewayId) {
    throw new Error(
      "Cloudflare AI Gateway is mandatory: set CF_AI_GATEWAY_ID (e.g. 'mandate')",
    );
  }

  return `https://gateway.ai.cloudflare.com/v1/${encodeURIComponent(accountId)}/${encodeURIComponent(gatewayId)}/${provider}`;
}

/**
 * Builds required headers for authenticated Cloudflare AI Gateways (`authentication: true`).
 */
export function buildAiGatewayHeaders(
  env: Pick<Env, "CF_AIG_TOKEN">,
): Record<string, string> {
  const token = env.CF_AIG_TOKEN?.trim();
  if (!token) {
    return {};
  }
  return {
    "cf-aig-authorization": `Bearer ${token}`,
  };
}
