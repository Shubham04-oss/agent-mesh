import { describe, expect, it } from "vitest";
import { buildComposioMcpRouterUrl } from "./index.js";

describe("composio integration helpers", () => {
  it("builds a properly encoded per-user Composio MCP router URL", () => {
    expect(buildComposioMcpRouterUrl("user_alice@acme.io")).toBe(
      "https://mcp.composio.dev/router/user_alice%40acme.io",
    );
  });
});
