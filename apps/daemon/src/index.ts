import crypto from "node:crypto";
import path from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { loadDaemonConfig } from "./config.js";
import { LocalComputerDriver } from "./drivers/local-microvm.js";
import { ByosCredentialProxy } from "./proxy.js";
import { CloudRelayClient } from "./relay-client.js";

async function main() {
  const config = loadDaemonConfig();
  const driver = new LocalComputerDriver(config.driver, config.proxyPort);
  const proxy = new ByosCredentialProxy();

  await driver.ensure({
    agentId: config.agentId,
    homeHostPath: path.join(config.agentHomeRoot, config.agentId),
  });

  const relay = new CloudRelayClient(config, driver, proxy);
  relay.start();

  // 1. Host-side BYOS Credential Proxy (loopback / vsock target for microVMs)
  const proxyApp = proxy.createApp(() => ({
    anthropicApiKey: process.env.ANTHROPIC_API_KEY,
    anthropicOAuthToken: process.env.ANTHROPIC_OAUTH_TOKEN,
    openaiApiKey: process.env.OPENAI_API_KEY,
    geminiApiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
    // ws:// -> http://, wss:// -> https://
    cloudBaseUrl: config.cloudRelayUrl.replace(/^ws/, "http").replace(/\/$/, ""),
    daemonDeviceToken: config.deviceToken,
  }));

  serve({
    fetch: proxyApp.fetch,
    port: config.proxyPort,
    hostname: "127.0.0.1",
  });

  // 2. Local Control Server + Network MCP Bridge
  const controlApp = new Hono();

  controlApp.get("/health", async (c) =>
    c.json({
      ok: true,
      agentId: config.agentId,
      driver: config.driver,
      relayConnected: relay.isConnected(),
      computer: await driver.status(config.agentId),
    }),
  );

  controlApp.post("/internal/network/ask-peer", async (c) => {
    const body = (await c.req.json()) as {
      fromAgentId: string;
      toAgentId: string;
      question: string;
      context?: string;
      timeoutSeconds?: number;
      parentTaskId?: string;
    };
    const correlationId = crypto.randomUUID();
    const sent = relay.sendFrame({
      type: "peer.ask",
      correlationId,
      fromAgentId: body.fromAgentId,
      toAgentId: body.toAgentId,
      // MCP servers may not inherit the CLI's env (Codex filters it), so fall back to the running task.
      parentTaskId: body.parentTaskId ?? relay.currentTaskFor(body.fromAgentId),
      hopDepth: 0, // ignored by the cloud; depth comes from the stored parent task
      question: body.question,
      context: body.context,
      timeoutSeconds: body.timeoutSeconds ?? 300,
    });
    return c.json({ correlationId, dispatched: sent });
  });

  controlApp.post("/internal/network/reply-peer", async (c) => {
    const body = (await c.req.json()) as {
      correlationId: string;
      fromAgentId: string;
      toAgentId: string;
      answer: string;
      status: "answered" | "denied" | "timed_out" | "failed";
    };
    const sent = relay.sendFrame({
      type: "peer.reply",
      ...body,
    });
    return c.json({ delivered: sent });
  });

  controlApp.post("/internal/network/approval", async (c) => {
    const body = (await c.req.json()) as {
      agentId: string;
      taskId: string;
      action: string;
      reason: string;
    };
    const approvalId = crypto.randomUUID();
    const sent = relay.sendFrame({
      type: "approval.request",
      approvalId,
      ...body,
    });
    return c.json({ approvalId, submitted: sent });
  });

  serve({
    fetch: controlApp.fetch,
    port: config.controlPort,
    hostname: "127.0.0.1",
  });

  console.log(
    `[daemon] control=http://127.0.0.1:${config.controlPort} proxy=http://127.0.0.1:${config.proxyPort} driver=${config.driver}`,
  );
}

main().catch((err) => {
  console.error("[daemon] fatal:", err);
  process.exit(1);
});
