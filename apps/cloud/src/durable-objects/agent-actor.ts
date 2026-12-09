import { DurableObject } from "cloudflare:workers";
import {
  MeshFrameSchema,
  type MeshFrame,
  type PeerAskFrame,
  type TaskDispatchFrame,
} from "@agent-mesh/shared";
import type { Env } from "../env.js";

type QueuedTaskRow = {
  task_id: string;
  payload: string;
  created_at: number;
};

/**
 * Per-agent Cloudflare Durable Object (`AgentActorDO`).
 * - Holds Hibernatable WebSockets to the user's Local BYOS Daemon & UI clients ($0 while idle).
 * - Stores offline tasks/messages durably in embedded SQLite until the local daemon wakes up.
 * - Uses DO Alarms for per-agent heartbeats & cloud-owned routine wakeups.
 * - Routes peer-to-peer agent questions via direct DO-to-DO RPC.
 */
export class AgentActorDO extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS offline_inbox (
        task_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS agent_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get("Upgrade") === "websocket") {
      const role = url.searchParams.get("role") ?? "daemon"; // daemon | ui
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];

      this.ctx.acceptWebSocket(server, [role]);

      if (role === "daemon") {
        this.flushOfflineInbox(server);
      }

      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/status") {
      const daemonSockets = this.ctx.getWebSockets("daemon");
      const uiSockets = this.ctx.getWebSockets("ui");
      const pending = this.sql
        .exec<{ cnt: number }>("SELECT COUNT(*) as cnt FROM offline_inbox")
        .one();

      return Response.json({
        online: daemonSockets.length > 0,
        daemonConnections: daemonSockets.length,
        uiConnections: uiSockets.length,
        offlineQueueDepth: pending?.cnt ?? 0,
      });
    }

    return new Response("Not Found", { status: 404 });
  }

  /**
   * Dispatches a task to this agent's connected Local BYOS Daemon.
   * If the laptop/daemon is offline, persists the task in SQLite inbox for instant replay on reconnect.
   */
  async dispatchTask(
    frame: TaskDispatchFrame,
  ): Promise<{ delivered: boolean; queued: boolean }> {
    const daemons = this.ctx.getWebSockets("daemon");
    const serialized = JSON.stringify(frame);

    if (daemons.length > 0) {
      for (const ws of daemons) {
        ws.send(serialized);
      }
      this.broadcastToUi(serialized);
      return { delivered: true, queued: false };
    }

    this.sql.exec(
      "INSERT OR REPLACE INTO offline_inbox (task_id, payload, created_at) VALUES (?, ?, ?)",
      frame.taskId,
      serialized,
      Date.now(),
    );
    return { delivered: false, queued: true };
  }

  /**
   * Schedules the next heartbeat or cloud-owned routine alarm for this agent.
   */
  async scheduleNextAlarm(runAtMs: number): Promise<void> {
    await this.ctx.storage.setAlarm(runAtMs);
  }

  override async alarm(): Promise<void> {
    const daemons = this.ctx.getWebSockets("daemon");
    const ping: MeshFrame = { type: "heartbeat.ping", timestamp: Date.now() };
    const serialized = JSON.stringify(ping);

    for (const ws of daemons) {
      ws.send(serialized);
    }
  }

  override async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    const raw =
      typeof message === "string"
        ? message
        : new TextDecoder().decode(message);

    let frame: MeshFrame;
    try {
      frame = MeshFrameSchema.parse(JSON.parse(raw));
    } catch {
      ws.send(JSON.stringify({ type: "error", message: "Invalid mesh frame" }));
      return;
    }

    switch (frame.type) {
      case "daemon.hello":
        this.sql.exec(
          "INSERT OR REPLACE INTO agent_meta (key, value) VALUES ('last_hello', ?)",
          JSON.stringify(frame),
        );
        this.flushOfflineInbox(ws);
        break;

      case "heartbeat.ping":
        ws.send(JSON.stringify({ type: "heartbeat.pong", timestamp: Date.now() }));
        break;

      case "task.stream":
      case "task.result":
      case "approval.request":
        this.broadcastToUi(JSON.stringify(frame));
        break;

      case "peer.ask":
        await this.forwardPeerAsk(frame);
        break;

      case "peer.reply": {
        const requesterId = this.env.AGENT_ACTOR.idFromName(frame.toAgentId);
        const requesterStub = this.env.AGENT_ACTOR.get(requesterId);
        await requesterStub.deliverPeerReply(frame);
        break;
      }

      default:
        break;
    }
  }

  async deliverPeerReply(frame: Extract<MeshFrame, { type: "peer.reply" }>): Promise<void> {
    const serialized = JSON.stringify(frame);
    for (const ws of this.ctx.getWebSockets("daemon")) {
      ws.send(serialized);
    }
    this.broadcastToUi(serialized);
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    ws.close();
  }

  private async forwardPeerAsk(frame: PeerAskFrame): Promise<void> {
    const targetId = this.env.AGENT_ACTOR.idFromName(frame.toAgentId);
    const targetStub = this.env.AGENT_ACTOR.get(targetId);

    const taskFrame: TaskDispatchFrame = {
      type: "task.dispatch",
      taskId: `peer_${frame.correlationId}`,
      threadId: `peer_thread_${frame.correlationId}`,
      agentId: frame.toAgentId,
      fromAgentId: frame.fromAgentId,
      prompt: [
        `[Delegated question from teammate agent ${frame.fromAgentId}]`,
        frame.question,
        frame.context ? `\nContext:\n${frame.context}` : "",
        `\nReply using reply_to_task with correlationId=${frame.correlationId}.`,
      ].join("\n"),
      provider: "claude",
      metadata: { correlationId: frame.correlationId },
    };

    await targetStub.dispatchTask(taskFrame);
  }

  private flushOfflineInbox(daemonSocket: WebSocket): void {
    const rows = this.sql
      .exec<QueuedTaskRow>(
        "SELECT task_id, payload, created_at FROM offline_inbox ORDER BY created_at ASC",
      )
      .toArray();

    for (const row of rows) {
      daemonSocket.send(row.payload);
      this.sql.exec("DELETE FROM offline_inbox WHERE task_id = ?", row.task_id);
    }
  }

  private broadcastToUi(serialized: string): void {
    for (const ui of this.ctx.getWebSockets("ui")) {
      ui.send(serialized);
    }
  }
}
