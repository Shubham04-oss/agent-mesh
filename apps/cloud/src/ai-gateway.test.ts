import { describe, expect, it } from "vitest";
import { buildAiGatewayHeaders, resolveAiGatewayUrl } from "./ai-gateway.js";

describe("Cloudflare AI Gateway (mandatory)", () => {
  it("resolves provider URLs for the mandate gateway", () => {
    const url = resolveAiGatewayUrl(
      { CF_ACCOUNT_ID: "acct_123", CF_AI_GATEWAY_ID: "mandate" },
      "anthropic",
    );
    expect(url).toBe(
      "https://gateway.ai.cloudflare.com/v1/acct_123/mandate/anthropic",
    );
  });

  it("throws when CF_ACCOUNT_ID or CF_AI_GATEWAY_ID is missing", () => {
    expect(() =>
      resolveAiGatewayUrl({ CF_AI_GATEWAY_ID: "mandate" }, "anthropic"),
    ).toThrow(/CF_ACCOUNT_ID/);

    expect(() =>
      resolveAiGatewayUrl(
        { CF_ACCOUNT_ID: "acct_123", CF_AI_GATEWAY_ID: "" },
        "anthropic",
      ),
    ).toThrow(/CF_AI_GATEWAY_ID/);
  });

  it("adds cf-aig-authorization header for authenticated gateways", () => {
    expect(buildAiGatewayHeaders({ CF_AIG_TOKEN: "aig_secret" })).toEqual({
      "cf-aig-authorization": "Bearer aig_secret",
    });
    expect(buildAiGatewayHeaders({})).toEqual({});
  });
});
