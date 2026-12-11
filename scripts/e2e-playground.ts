import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import WebSocket from "ws";

const CLOUD_HTTP = process.env.CLOUD_HTTP_URL ?? "http://localhost:8787";
const CLOUD_WS = process.env.CLOUD_WS_URL ?? "ws://localhost:8787";
const DAEMON_TOKEN = process.env.DAEMON_DEVICE_TOKEN ?? "dev-local-token";
const COMPOSIO_SECRET =
  process.env.COMPOSIO_WEBHOOK_SECRET ?? "dev-composio-webhook-secret";

function extractCookies(res: Response, jar: Map<string, string>) {
  const setCookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [];
  for (const raw of setCookies) {
    const first = raw.split(";")[0];
    if (!first) continue;
    const eq = first.indexOf("=");
    if (eq > 0) {
      jar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
    }
  }
}

function cookieHeader(jar: Map<string, string>): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function waitForFrame(
  ws: WebSocket,
  predicate: (msg: Record<string, unknown>) => boolean,
  timeoutMs = 8000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for WS frame`));
    }, timeoutMs);

    const onMessage = (raw: WebSocket.RawData) => {
      try {
        const parsed = JSON.parse(raw.toString("utf8")) as Record<
          string,
          unknown
        >;
        if (predicate(parsed)) {
          cleanup();
          resolve(parsed);
        }
      } catch {
        // ignore non-JSON
      }
    };

    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };

    const cleanup = () => {
      clearTimeout(timer);
      ws.off("message", onMessage);
      ws.off("error", onError);
    };

    ws.on("message", onMessage);
    ws.on("error", onError);
  });
}

function openWs(url: string, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

async function run() {
  const jar = new Map<string, string>();
  const authedFetch = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    const cookie = cookieHeader(jar);
    if (cookie) headers.set("cookie", cookie);
    headers.set("origin", "http://localhost:5173");
    const res = await fetch(`${CLOUD_HTTP}${path}`, { ...init, headers });
    extractCookies(res, jar);
    return res;
  };

  console.log("1. Checking cloud health & fail-closed unauthenticated routes...");
  const health = await fetch(`${CLOUD_HTTP}/health`);
  assert.equal(health.status, 200);
  const unauthAgents = await fetch(`${CLOUD_HTTP}/api/agents`);
  assert.equal(unauthAgents.status, 401);
  console.log("   ✓ /health OK, unauthenticated /api/agents rejected (401)");

  console.log("2. Signing in via Better Auth + joining seeded Acme AI (org-demo)...");
  // The seeded alice@acme.local (same password as the web dev quick sign-in) claims the seeded
  // personal agent-alice via /api/me/agent below; personal agents are owner-only.
  const email = "alice@acme.local";
  const password = "playground-password-123";

  let authRes = await authedFetch("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!authRes.ok) {
    authRes = await authedFetch("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "E2E Alice", email, password }),
    });
  }
  assert.equal(authRes.ok, true, `Better Auth failed: ${await authRes.clone().text()}`);

  const joinRes = await authedFetch("/api/dev/join-demo-org", { method: "POST" });
  assert.equal(joinRes.status, 200);

  const activeRes = await authedFetch("/api/auth/organization/set-active", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ organizationId: "org-demo" }),
  });
  assert.equal(activeRes.ok, true, `set-active failed: ${await activeRes.text()}`);

  const claimRes = await authedFetch("/api/me/agent");
  assert.equal(claimRes.status, 200, `claiming agent-alice failed: ${await claimRes.clone().text()}`);
  assert.equal(((await claimRes.json()) as { agent: { id: string } }).agent.id, "agent-alice");

  const fleetRes = await authedFetch("/api/agents");
  assert.equal(fleetRes.status, 200);
  const fleet = (await fleetRes.json()) as {
    agents: Array<{ id: string }>;
    grants: Array<{ subjectId: string; targetId: string }>;
  };
  assert.ok(fleet.agents.some((a) => a.id === "agent-alice"));
  assert.ok(fleet.agents.some((a) => a.id === "agent-bob"));
  assert.ok(
    fleet.grants.some(
      (g) => g.subjectId === "agent-alice" && g.targetId === "agent-bob",
    ),
  );
  const approvalsRes = await authedFetch("/api/approvals");
  assert.equal(approvalsRes.status, 200);
  const approvalsBody = (await approvalsRes.json()) as { approvals: unknown[] };
  assert.ok(Array.isArray(approvalsBody.approvals));
  console.log("   ✓ Better Auth session + org-demo fleet, grants, and approvals inbox verified");

  console.log("3. Testing UI WebSocket role isolation (must reject daemon spoofing)...");
  const uiWs = await openWs(`${CLOUD_WS}/ws/agent/agent-alice`, {
    cookie: cookieHeader(jar),
    origin: "http://localhost:5173",
  });
  const spoofRejected = waitForFrame(
    uiWs,
    (m) => m.type === "error" && String(m.message).includes("not allowed"),
  );
  uiWs.send(
    JSON.stringify({
      type: "daemon.hello",
      agentId: "agent-alice",
      deviceId: "spoof",
      providers: ["claude"],
      driver: "local-dev",
      timestamp: Date.now(),
    }),
  );
  await spoofRejected;
  console.log("   ✓ UI socket blocked from spoofing daemon.hello");

  console.log("4. Testing offline inbox -> daemon reconnect replay -> DO SQLite persistence...");
  const runId = Date.now();
  const taskId = `e2e_task_${runId}`;
  const threadId = `e2e_thread_${runId}`;

  const dispatchRes = await authedFetch("/api/agents/agent-alice/tasks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      taskId,
      threadId,
      prompt: "Check in with Bob about the API migration",
      provider: "claude",
      // Attempt to spoof peer provenance — server must reset these!
      fromAgentId: "agent-spoofed",
      hopDepth: 4,
    }),
  });
  assert.equal(dispatchRes.status, 202);
  const dispatchData = (await dispatchRes.json()) as {
    delivered: boolean;
    queued: boolean;
  };
  assert.equal(dispatchData.queued, true);

  const aliceWs = await openWs(
    `${CLOUD_WS}/ws/agent/agent-alice?token=${encodeURIComponent(DAEMON_TOKEN)}`,
  );
  const replayedTaskPromise = waitForFrame(
    aliceWs,
    (m) => m.type === "task.dispatch" && m.taskId === taskId,
  );
  aliceWs.send(
    JSON.stringify({
      type: "daemon.hello",
      agentId: "agent-alice",
      deviceId: "macbook-e2e",
      providers: ["claude"],
      driver: "local-dev",
      timestamp: Date.now(),
    }),
  );
  const replayedTask = await replayedTaskPromise;
  assert.equal(replayedTask.fromAgentId, null, "API route must strip forged fromAgentId");
  assert.equal(replayedTask.hopDepth, 0, "API route must reset forged hopDepth");

  aliceWs.send(
    JSON.stringify({
      type: "task.result",
      taskId,
      threadId,
      agentId: "agent-alice",
      status: "completed",
      output: "Checking with Bob now.",
      providerSessionId: "claude_sess_e2e_1",
      timestamp: Date.now(),
    }),
  );

  // Brief settle for DO SQLite write
  await new Promise((r) => setTimeout(r, 150));
  const msgsRes = await authedFetch(
    `/api/agents/agent-alice/threads/${encodeURIComponent(threadId)}/messages`,
  );
  assert.equal(msgsRes.status, 200);
  const msgsBody = (await msgsRes.json()) as {
    messages: Array<{ role: string; content: string }>;
  };
  assert.ok(msgsBody.messages.length >= 2);
  assert.equal(msgsBody.messages[0]?.role, "user");
  assert.equal(msgsBody.messages[1]?.role, "assistant");
  console.log("   ✓ Offline inbox replay + provenance reset + DO SQLite history verified");

  console.log("5. Testing live peer-to-peer delegation (agent-alice -> agent-bob -> agent-alice)...");
  const bobWs = await openWs(
    `${CLOUD_WS}/ws/agent/agent-bob?token=${encodeURIComponent(DAEMON_TOKEN)}`,
  );
  bobWs.send(
    JSON.stringify({
      type: "daemon.hello",
      agentId: "agent-bob",
      deviceId: "bob-box-e2e",
      providers: ["claude"],
      driver: "local-dev",
      timestamp: Date.now(),
    }),
  );
  await new Promise((r) => setTimeout(r, 100));

  const correlationId = `corr_${runId}`;
  const bobReceivesTask = waitForFrame(
    bobWs,
    (m) => m.type === "task.dispatch" && m.taskId === `peer_${correlationId}`,
  );
  aliceWs.send(
    JSON.stringify({
      type: "peer.ask",
      correlationId,
      fromAgentId: "agent-alice",
      toAgentId: "agent-bob",
      parentTaskId: taskId,
      hopDepth: 0,
      question: "Is the Drizzle Postgres migration green?",
      timeoutSeconds: 60,
    }),
  );

  const bobTask = await bobReceivesTask;
  assert.equal(bobTask.fromAgentId, "agent-alice");
  assert.equal(bobTask.hopDepth, 1);
  assert.equal(
    (bobTask.metadata as Record<string, unknown> | undefined)?.memoryBoundary,
    "work_only",
  );

  const aliceReceivesReply = waitForFrame(
    aliceWs,
    (m) => m.type === "peer.reply" && m.correlationId === correlationId,
  );
  bobWs.send(
    JSON.stringify({
      type: "peer.reply",
      correlationId,
      fromAgentId: "agent-bob",
      toAgentId: "agent-alice",
      answer: "Yes, all 23 tables are pushed on oryxa-a1!",
      status: "answered",
    }),
  );
  const reply = await aliceReceivesReply;
  assert.equal(reply.status, "answered");
  assert.equal(reply.answer, "Yes, all 23 tables are pushed on oryxa-a1!");
  console.log("   ✓ Live peer.ask -> agent_grants (work_only) -> peer.reply verified");

  console.log("6. Testing fail-closed grant denial (ungranted agent-system-triage)...");
  const deniedCorr = `corr_denied_${runId}`;
  const deniedReplyPromise = waitForFrame(
    aliceWs,
    (m) => m.type === "peer.reply" && m.correlationId === deniedCorr,
  );
  aliceWs.send(
    JSON.stringify({
      type: "peer.ask",
      correlationId: deniedCorr,
      fromAgentId: "agent-alice",
      toAgentId: "agent-system-triage",
      parentTaskId: taskId,
      hopDepth: 0,
      question: "Unauthorized ask",
      timeoutSeconds: 60,
    }),
  );
  const deniedReply = await deniedReplyPromise;
  assert.equal(deniedReply.status, "denied");
  console.log("   ✓ Ungranted peer ask denied cleanly");

  console.log("7. Testing Composio SDK webhooks (signature, trigger_subscriptions routing, retry dedupe) + R2 cold archive...");
  const signHook = (body: string, id: string) => {
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac("sha256", COMPOSIO_SECRET).update(`${id}.${ts}.${body}`).digest("base64");
    return {
      "content-type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": ts,
      "webhook-signature": `v1,${sig}`,
    };
  };
  // Composio V3 trigger payload; trigger_id must match a seeded trigger_subscriptions row to be routed.
  const v3Hook = (triggerId: string) =>
    JSON.stringify({
      id: `evt_${runId}`,
      timestamp: new Date().toISOString(),
      type: "composio.trigger.message",
      metadata: {
        log_id: `log_${runId}`,
        trigger_slug: "LINEAR_ISSUE_ASSIGNED_TRIGGER",
        trigger_id: triggerId,
        connected_account_id: "ca_demo",
        auth_config_id: "ac_demo",
        user_id: "agent-alice",
      },
      data: { issue: "ENG-42", runId },
    });
  const postHook = (body: string, headers: Record<string, string> = { "content-type": "application/json" }) =>
    fetch(`${CLOUD_HTTP}/api/composio/webhooks`, { method: "POST", headers, body });

  const routedBody = v3Hook("ti_demo_linear_assigned");
  const unsignedHook = await postHook(routedBody);
  if (unsignedHook.status === 503) {
    // COMPOSIO_API_KEY unset: the SDK webhook route is disabled entirely (fail closed).
    const signedHook = await postHook(routedBody, signHook(routedBody, `msg_${runId}`));
    assert.equal(signedHook.status, 503);
    console.log("   ✓ Composio not configured (COMPOSIO_API_KEY unset): webhooks fail closed with 503");
  } else {
    assert.equal(unsignedHook.status, 401);

    const unknownBody = v3Hook("ti_not_subscribed");
    const unknownHook = await postHook(unknownBody, signHook(unknownBody, `msg_${runId}_unknown`));
    assert.equal(unknownHook.status, 202);
    assert.deepEqual(await unknownHook.json(), { accepted: false });

    // Deliver the routed trigger twice with the same webhook-id, as a Composio retry would.
    const hookId = `msg_${runId}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const hook = await postHook(routedBody, signHook(routedBody, hookId));
      assert.equal(hook.status, 202);
      assert.deepEqual(await hook.json(), { accepted: true });
    }

    const countTriggerTasks = async () => {
      const res = await authedFetch("/api/agents/agent-alice/threads/trig_thread_agent-alice/messages");
      assert.equal(res.status, 200);
      const { messages } = (await res.json()) as { messages: Array<{ taskId: string | null }> };
      return messages.filter((m) => m.taskId === `trig_composio_${hookId}`).length;
    };
    const deadline = Date.now() + 20_000;
    while ((await countTriggerTasks()) === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
    }
    // Let the retried delivery pass through the queue (max_batch_timeout 5s) before counting again.
    await new Promise((r) => setTimeout(r, 6_000));
    assert.equal(await countTriggerTasks(), 1, "routed Composio trigger should reach agent-alice exactly once");
    console.log("   ✓ Unsigned → 401, unsubscribed trigger ignored, routed trigger delivered once despite retry");
  }

  const archiveRes = await authedFetch(
    `/api/agents/agent-alice/threads/${encodeURIComponent(threadId)}/archive`,
    { method: "POST" },
  );
  assert.equal(archiveRes.status, 200);
  const archiveData = (await archiveRes.json()) as {
    r2ArchiveKey: string;
    archivedMessages: number;
  };
  assert.equal(archiveData.r2ArchiveKey, `agents/agent-alice/threads/${threadId}.jsonl`);
  assert.ok(archiveData.archivedMessages >= 2);
  console.log("   ✓ Composio HMAC webhook + Cloudflare R2 thread archival verified");

  aliceWs.close();
  bobWs.close();
  uiWs.close();

  console.log("\nALL 7 LIVE E2E PLAYGROUND SCENARIOS PASSED!");
}

run().catch((err) => {
  console.error("\nE2E FAILED:", err);
  process.exit(1);
});
