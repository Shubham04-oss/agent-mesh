import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildComposioMcpRouterUrl, verifyComposioWebhook } from "./index.js";

describe("composio integration helpers", () => {
  it("builds a properly encoded per-user Composio MCP router URL", () => {
    expect(buildComposioMcpRouterUrl("user_alice@acme.io")).toBe(
      "https://mcp.composio.dev/router/user_alice%40acme.io",
    );
  });
});

describe("verifyComposioWebhook", () => {
  const secret = "test-secret";
  const body = JSON.stringify({ triggerName: "GITHUB_PUSH", data: { a: 1 } });
  const now = 1_700_000_000;

  function sign(id: string, ts: number, raw: string, key: string | Buffer = secret) {
    const sig = createHmac("sha256", key).update(`${id}.${ts}.${raw}`).digest("base64");
    return new Headers({
      "webhook-id": id,
      "webhook-timestamp": String(ts),
      "webhook-signature": `v1,${sig}`,
    });
  }

  it("accepts a valid signature", async () => {
    expect(await verifyComposioWebhook(secret, sign("msg_1", now, body), body, now)).toBe(true);
  });

  it("accepts whsec_ base64 secrets", async () => {
    const raw = Buffer.from("raw-key-bytes");
    const whsec = `whsec_${raw.toString("base64")}`;
    expect(await verifyComposioWebhook(whsec, sign("msg_1", now, body, raw), body, now)).toBe(true);
  });

  it("fails closed on a malformed whsec_ secret", async () => {
    expect(await verifyComposioWebhook("whsec_!!not-base64!!", sign("msg_1", now, body), body, now)).toBe(false);
  });

  it("rejects a tampered body", async () => {
    const headers = sign("msg_1", now, body);
    expect(await verifyComposioWebhook(secret, headers, body + " ", now)).toBe(false);
  });

  it("rejects a wrong secret", async () => {
    const headers = sign("msg_1", now, body, "other");
    expect(await verifyComposioWebhook(secret, headers, body, now)).toBe(false);
  });

  it("rejects stale timestamps", async () => {
    const headers = sign("msg_1", now - 301, body);
    expect(await verifyComposioWebhook(secret, headers, body, now)).toBe(false);
  });

  it("fails closed when secret or headers are missing", async () => {
    expect(await verifyComposioWebhook(undefined, sign("msg_1", now, body), body, now)).toBe(false);
    expect(await verifyComposioWebhook(secret, new Headers(), body, now)).toBe(false);
  });
});
