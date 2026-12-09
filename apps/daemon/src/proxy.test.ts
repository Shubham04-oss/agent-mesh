import http from "node:http";
import type { AddressInfo } from "node:net";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

describe("ByosCredentialProxy forwarding", () => {
  let server: http.Server;
  let origin: string;
  let received: { headers: http.IncomingHttpHeaders; body: string } | null;
  let gzipResponse = false;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        received = { headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
        const payload = Buffer.from(JSON.stringify({ id: "msg_1", ok: true }));
        if (gzipResponse) {
          const gz = zlib.gzipSync(payload);
          res.writeHead(200, {
            "content-type": "application/json",
            "content-encoding": "gzip",
            "content-length": String(gz.length),
          });
          res.end(gz);
        } else {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(payload);
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const setup = () => {
    received = null;
    const proxy = new ByosCredentialProxy();
    const app = proxy.createApp(() => ({ anthropicApiKey: "sk-ant-real" }), {
      anthropic: origin,
      openai: origin,
      gemini: origin,
    });
    return { app, token: proxy.issueSessionToken("agent-alice") };
  };

  it("streams the POST body upstream and swaps the sandbox token for the real key", async () => {
    gzipResponse = false;
    const { app, token } = setup();
    const body = JSON.stringify({ model: "claude", messages: [{ role: "user", content: "hi" }] });

    const res = await app.request("/anthropic/v1/messages?beta=true", {
      method: "POST",
      headers: { "x-api-key": token, "content-type": "application/json" },
      body,
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "msg_1", ok: true });
    expect(received?.body).toBe(body);
    expect(received?.headers["x-api-key"]).toBe("sk-ant-real");
    expect(JSON.stringify(received?.headers)).not.toContain(token);
  });

  it("returns readable JSON when the upstream responds gzip-encoded", async () => {
    gzipResponse = true;
    const { app, token } = setup();

    const res = await app.request("/anthropic/v1/messages", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: "{}",
    });

    expect(res.headers.get("content-encoding")).toBeNull();
    expect(await res.json()).toEqual({ id: "msg_1", ok: true });
  });
});
