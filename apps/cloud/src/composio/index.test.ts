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

  async function sign(id: string, ts: number, raw: string, key: string | Uint8Array = secret) {
    const keyBytes = typeof key === "string" ? new TextEncoder().encode(key) : key;
    const cryptoKey = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(`${id}.${ts}.${raw}`));
    const sig = btoa(String.fromCharCode(...new Uint8Array(mac)));
    return new Headers({
      "webhook-id": id,
      "webhook-timestamp": String(ts),
      "webhook-signature": `v1,${sig}`,
    });
  }

  it("accepts a valid signature", async () => {
    expect(await verifyComposioWebhook(secret, await sign("msg_1", now, body), body, now)).toBe(true);
  });

  it("accepts whsec_ base64 secrets", async () => {
    const raw = new TextEncoder().encode("raw-key-bytes");
    const whsec = `whsec_${btoa("raw-key-bytes")}`;
    expect(await verifyComposioWebhook(whsec, await sign("msg_1", now, body, raw), body, now)).toBe(true);
  });

  it("fails closed on a malformed whsec_ secret", async () => {
    expect(await verifyComposioWebhook("whsec_!!not-base64!!", await sign("msg_1", now, body), body, now)).toBe(false);
  });

  it("rejects a tampered body", async () => {
    const headers = await sign("msg_1", now, body);
    expect(await verifyComposioWebhook(secret, headers, body + " ", now)).toBe(false);
  });

  it("rejects a wrong secret", async () => {
    const headers = await sign("msg_1", now, body, "other");
    expect(await verifyComposioWebhook(secret, headers, body, now)).toBe(false);
  });

  it("rejects stale timestamps", async () => {
    const headers = await sign("msg_1", now - 301, body);
    expect(await verifyComposioWebhook(secret, headers, body, now)).toBe(false);
  });

  it("fails closed when secret or headers are missing", async () => {
    expect(await verifyComposioWebhook(undefined, await sign("msg_1", now, body), body, now)).toBe(false);
    expect(await verifyComposioWebhook(secret, new Headers(), body, now)).toBe(false);
  });
});
