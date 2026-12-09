import { describe, expect, it } from "vitest";
import { ByosCredentialProxy } from "./proxy.js";

describe("ByosCredentialProxy", () => {
  it("rejects unauthorized sandbox requests and issues/revokes opaque session tokens", async () => {
    const proxy = new ByosCredentialProxy();
    const app = proxy.createApp(() => ({ anthropicApiKey: "sk-ant-real" }));

    const denied = await app.request("/anthropic/v1/messages", {
      method: "POST",
      headers: { authorization: "Bearer bogus" },
    });
    expect(denied.status).toBe(401);

    const token = proxy.issueSessionToken("agent-alice");
    expect(token.startsWith("sbx_")).toBe(true);

    const health = await app.request("/health");
    expect(await health.json()).toEqual({ ok: true, activeSessions: 1 });

    proxy.revokeSessionToken(token);
    const healthAfter = await app.request("/health");
    expect(await healthAfter.json()).toEqual({ ok: true, activeSessions: 0 });
  });
});
