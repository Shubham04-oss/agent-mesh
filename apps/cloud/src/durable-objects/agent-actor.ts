import { DurableObject } from "cloudflare:workers";
import {
  MAX_DELEGATION_HOP_DEPTH,
  MeshFrameSchema,
  type ChatMessageRecord,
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

type AgentSessionRow = {
  thread_id: string;
  provider: string;
  provider_session_id: string | null;
  model: string | null;
  status: string;
  message_count: number;
  updated_at: number;
};

type ChatMessageRow = {
  id: string;
  thread_id: string;
  task_id: string | null;
  role: string;
  sender_agent_id: string | null;
  kind: string;
  content: string;
  tool_name: string | null;
  created_at: number;
};

type TaskThreadLookupRow = {
  thread_id: string;
};

/**
 * Per-agent Cloudflare Durable Object (`AgentActorDO`).
 * - Owns hot agentic chats, tool streams, and live CLI provider sessions (`claude --resume` / `codex`) in embedded SQLite.
 * - Holds Hibernatable WebSockets to the user's Local BYOS Daemon & TanStack Start UI ($0 while idle).
 * - Persists offline tasks in SQLite inbox and replays them immediately when the laptop reconnects.
 * - Archives cold threads to Cloudflare R2 (`AGENT_STORAGE`) as JSONL so DO SQLite stays lean.
 * - Routes peer-to-peer teammate questions via direct DO-to-DO RPC.
 */
export class AgentActorDO extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS agent_sessions (
        thread_id TEXT PRIMARY KEY,
        provider TEXT NOT NULL DEFAULT 'claude',
        provider_session_id TEXT,
        model TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        message_count INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        task_id TEXT,
        role TEXT NOT NULL,
        sender_agent_id TEXT,
        kind TEXT NOT NULL DEFAULT 'text',
        content TEXT NOT NULL,
        tool_name TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chat_messages_thread_time
        ON chat_messages (thread_id, created_at);
      CREATE TABLE IF NOT EXISTS pending_peer_calls (
        correlation_id TEXT PRIMARY KEY,
        thread_id TEXT,
        from_agent_id TEXT NOT NULL,
        to_agent_id TEXT NOT NULL,
        question TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        answer TEXT,
        created_at INTEGER NOT NULL,
        resolved_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS task_threads (
        task_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL
      );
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
      const threads = this.sql
        .exec<{ cnt: number }>("SELECT COUNT(*) as cnt FROM agent_sessions")
        .one();

      return Response.json({
        online: daemonSockets.length > 0,
        daemonConnections: daemonSockets.length,
        uiConnections: uiSockets.length,
        offlineQueueDepth: pending?.cnt ?? 0,
        hotThreadCount: threads?.cnt ?? 0,
      });
    }

    if (url.pathname === "/threads" && request.method === "GET") {
      const sessions = this.sql
        .exec<AgentSessionRow>(
          "SELECT thread_id, provider, provider_session_id, model, status, message_count, updated_at FROM agent_sessions ORDER BY updated_at DESC LIMIT 100",
        )
        .toArray();
      return Response.json({ threads: sessions });
    }

    const messagesMatch = url.pathname.match(/^\/threads\/([^/]+)\/messages$/);
    if (messagesMatch?.[1] && request.method === "GET") {
      const threadId = decodeURIComponent(messagesMatch[1]);
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 200), 500);
      const rows = this.sql
        .exec<ChatMessageRow>(
          "SELECT id, thread_id, task_id, role, sender_agent_id, kind, content, tool_name, created_at FROM chat_messages WHERE thread_id = ? ORDER BY created_at ASC LIMIT ?",
          threadId,
          limit,
        )
        .toArray();

      const messages: ChatMessageRecord[] = rows.map((row) => ({
        id: row.id,
        threadId: row.thread_id,
        taskId: row.task_id,
        role: row.role as ChatMessageRecord["role"],
        senderAgentId: row.sender_agent_id,
        kind: row.kind as ChatMessageRecord["kind"],
        content: row.content,
        toolName: row.tool_name,
        createdAt: row.created_at,
      }));
      return Response.json({ threadId, messages });
    }

    const archiveMatch = url.pathname.match(/^\/threads\/([^/]+)\/archive$/);
    if (archiveMatch?.[1] && request.method === "POST") {
      const threadId = decodeURIComponent(archiveMatch[1]);
      const agentId = url.searchParams.get("agentId") ?? "unknown-agent";
      const archived = await this.archiveThreadToR2(agentId, threadId);
      return Response.json(archived);
    }

    return new Response("Not Found", { status: 404 });
  }

  /**
   * Dispatches a task to this agent's connected Local BYOS Daemon and records
   * the incoming turn in embedded SQLite (`agent_sessions` + `chat_messages`).
   */
  async dispatchTask(
    frame: TaskDispatchFrame,
  ): Promise<{ delivered: boolean; queued: boolean }> {
    const now = Date.now();
    this.upsertSession(frame.threadId, frame.provider, frame.model ?? null, null, now);
    this.sql.exec(
      "INSERT OR REPLACE INTO task_threads (task_id, thread_id) VALUES (?, ?)",
      frame.taskId,
      frame.threadId,
    );
    this.appendMessage({
      id: `msg_${crypto.randomUUID()}`,
      threadId: frame.threadId,
      taskId: frame.taskId,
      role: frame.fromAgentId ? "peer_agent" : "user",
      senderAgentId: frame.fromAgentId ?? null,
      kind: "text",
      content: frame.prompt,
      toolName: null,
      createdAt: now,
    });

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
      now,
    );
    return { delivered: false, queued: true };
  }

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

      case "task.stream": {
        const threadId = frame.threadId ?? this.lookupThreadForTask(frame.taskId);
        if (threadId) {
          if (frame.providerSessionId) {
            this.updateProviderSessionId(threadId, frame.providerSessionId, frame.timestamp);
          }
          this.appendMessage({
            id: `msg_${crypto.randomUUID()}`,
            threadId,
            taskId: frame.taskId,
            role: frame.kind === "tool_call" || frame.kind === "tool_result" ? "tool" : "assistant",
            senderAgentId: frame.agentId,
            kind: frame.kind,
            content: frame.content,
            toolName: frame.toolName ?? null,
            createdAt: frame.timestamp,
          });
        }
        this.broadcastToUi(JSON.stringify(frame));
        break;
      }

      case "task.result": {
        const threadId = frame.threadId ?? this.lookupThreadForTask(frame.taskId);
        if (threadId) {
          if (frame.providerSessionId) {
            this.updateProviderSessionId(threadId, frame.providerSessionId, frame.timestamp);
          }
          this.appendMessage({
            id: `msg_${crypto.randomUUID()}`,
            threadId,
            taskId: frame.taskId,
            role: "assistant",
            senderAgentId: frame.agentId,
            kind: frame.status === "failed" ? "error" : "text",
            content: frame.output || frame.error || "",
            toolName: null,
            createdAt: frame.timestamp,
          });
        }
        this.broadcastToUi(JSON.stringify(frame));
        break;
      }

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

  async deliverPeerReply(
    frame: Extract<MeshFrame, { type: "peer.reply" }>,
  ): Promise<void> {
    const now = Date.now();
    this.sql.exec(
      "UPDATE pending_peer_calls SET status = ?, answer = ?, resolved_at = ? WHERE correlation_id = ?",
      frame.status,
      frame.answer,
      now,
      frame.correlationId,
    );

    const serialized = JSON.stringify(frame);
    for (const ws of this.ctx.getWebSockets("daemon")) {
      ws.send(serialized);
    }
    this.broadcastToUi(serialized);
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    ws.close();
  }

  private async archiveThreadToR2(
    agentId: string,
    threadId: string,
  ): Promise<{ threadId: string; r2ArchiveKey: string; archivedMessages: number }> {
    const rows = this.sql
      .exec<ChatMessageRow>(
        "SELECT id, thread_id, task_id, role, sender_agent_id, kind, content, tool_name, created_at FROM chat_messages WHERE thread_id = ? ORDER BY created_at ASC",
        threadId,
      )
      .toArray();

    const jsonl = rows.map((r) => JSON.stringify(r)).join("\n");
    const r2ArchiveKey = `agents/${agentId}/threads/${threadId}.jsonl`;

    await this.env.AGENT_STORAGE.put(r2ArchiveKey, jsonl, {
      httpMetadata: { contentType: "application/x-ndjson" },
    });

    this.sql.exec(
      "UPDATE agent_sessions SET status = 'archived', updated_at = ? WHERE thread_id = ?",
      Date.now(),
      threadId,
    );
    this.sql.exec("DELETE FROM chat_messages WHERE thread_id = ?", threadId);

    return {
      threadId,
      r2ArchiveKey,
      archivedMessages: rows.length,
    };
  }

  private async forwardPeerAsk(frame: PeerAskFrame): Promise<void> {
    const nextHopDepth = frame.hopDepth + 1;
    if (nextHopDepth > MAX_DELEGATION_HOP_DEPTH) {
      await this.deliverPeerReply({
        type: "peer.reply",
        correlationId: frame.correlationId,
        fromAgentId: frame.toAgentId,
        toAgentId: frame.fromAgentId,
        answer: `Delegation blocked: max hop depth (${MAX_DELEGATION_HOP_DEPTH}) exceeded.`,
        status: "denied",
      });
      return;
    }

    const now = Date.now();
    this.sql.exec(
      "INSERT OR REPLACE INTO pending_peer_calls (correlation_id, from_agent_id, to_agent_id, question, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
      frame.correlationId,
      frame.fromAgentId,
      frame.toAgentId,
      frame.question,
      now,
    );

    const targetId = this.env.AGENT_ACTOR.idFromName(frame.toAgentId);
    const targetStub = this.env.AGENT_ACTOR.get(targetId);

    const taskFrame: TaskDispatchFrame = {
      type: "task.dispatch",
      taskId: `peer_${frame.correlationId}`,
      threadId: `peer_thread_${frame.correlationId}`,
      agentId: frame.toAgentId,
      fromAgentId: frame.fromAgentId,
      parentTaskId: frame.parentTaskId,
      rootTaskId: frame.rootTaskId ?? frame.parentTaskId ?? `peer_${frame.correlationId}`,
      hopDepth: nextHopDepth,
      idempotencyKey: `peer_${frame.correlationId}`,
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

  private upsertSession(
    threadId: string,
    provider: string,
    model: string | null,
    providerSessionId: string | null,
    now: number,
  ): void {
    this.sql.exec(
      `INSERT INTO agent_sessions (thread_id, provider, provider_session_id, model, status, message_count, updated_at)
       VALUES (?, ?, ?, ?, 'active', 0, ?)
       ON CONFLICT(thread_id) DO UPDATE SET
         provider = excluded.provider,
         model = COALESCE(excluded.model, agent_sessions.model),
         provider_session_id = COALESCE(excluded.provider_session_id, agent_sessions.provider_session_id),
         status = 'active',
         updated_at = excluded.updated_at`,
      threadId,
      provider,
      providerSessionId,
      model,
      now,
    );
  }

  private updateProviderSessionId(
    threadId: string,
    providerSessionId: string,
    now: number,
  ): void {
    this.sql.exec(
      "UPDATE agent_sessions SET provider_session_id = ?, updated_at = ? WHERE thread_id = ?",
      providerSessionId,
      now,
      threadId,
    );
  }

  private appendMessage(msg: ChatMessageRecord): void {
    this.sql.exec(
      `INSERT INTO chat_messages (id, thread_id, task_id, role, sender_agent_id, kind, content, tool_name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      msg.id,
      msg.threadId,
      msg.taskId,
      msg.role,
      msg.senderAgentId,
      msg.kind,
      msg.content,
      msg.toolName,
      msg.createdAt,
    );
    this.sql.exec(
      "UPDATE agent_sessions SET message_count = message_count + 1, updated_at = ? WHERE thread_id = ?",
      msg.createdAt,
      msg.threadId,
    );
  }

  private lookupThreadForTask(taskId: string): string | null {
    const rows = this.sql
      .exec<TaskThreadLookupRow>(
        "SELECT thread_id FROM task_threads WHERE task_id = ?",
        taskId,
      )
      .toArray();
    return rows[0]?.thread_id ?? null;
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
