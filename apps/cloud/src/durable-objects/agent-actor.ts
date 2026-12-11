import { DurableObject } from "cloudflare:workers";
import { createDb } from "@agent-mesh/db";
import {
  MeshFrameSchema,
  type ApprovalRequestFrame,
  type ApprovalResolveFrame,
  type ChatMessageRecord,
  type MeshFrame,
  type PeerAskFrame,
  type TaskDispatchFrame,
} from "@agent-mesh/shared";
import type { Env } from "../env.js";
import { decideNextHop } from "./delegation.js";

const HEARTBEAT_INTERVAL_MS = 30_000;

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

type TaskRecordRow = {
  agent_id: string | null;
  from_agent_id: string | null;
  hop_depth: number | null;
  root_task_id: string | null;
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
      CREATE TABLE IF NOT EXISTS seen_idempotency_keys (
        idempotency_key TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    // Idempotent migration: delegation provenance for tasks dispatched to this agent.
    const existing = new Set(
      this.sql
        .exec<{ name: string }>("PRAGMA table_info(task_threads)")
        .toArray()
        .map((c) => c.name),
    );
    for (const [col, type] of [
      ["agent_id", "TEXT"],
      ["from_agent_id", "TEXT"],
      ["hop_depth", "INTEGER"],
      ["root_task_id", "TEXT"],
    ] as const) {
      if (!existing.has(col)) {
        this.sql.exec(`ALTER TABLE task_threads ADD COLUMN ${col} ${type}`);
      }
    }
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get("Upgrade") === "websocket") {
      const role = url.searchParams.get("role") ?? "daemon"; // daemon | ui
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];

      this.ctx.acceptWebSocket(server, [role]);

      // Inbox is flushed on daemon.hello only, to avoid double-sending on one connection.
      if (role === "daemon" && (await this.ctx.storage.getAlarm()) === null) {
        await this.ctx.storage.setAlarm(Date.now() + HEARTBEAT_INTERVAL_MS);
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
  ): Promise<{ delivered: boolean; queued: boolean; duplicate?: boolean }> {
    const now = Date.now();
    if (frame.idempotencyKey && !this.claimKey(frame.idempotencyKey, frame.taskId, now)) {
      return { delivered: false, queued: false, duplicate: true };
    }
    this.upsertSession(frame.threadId, frame.provider, frame.model ?? null, null, now);
    this.sql.exec(
      "INSERT OR REPLACE INTO task_threads (task_id, thread_id, agent_id, from_agent_id, hop_depth, root_task_id) VALUES (?, ?, ?, ?, ?, ?)",
      frame.taskId,
      frame.threadId,
      frame.agentId,
      frame.fromAgentId ?? null,
      frame.hopDepth ?? 0,
      frame.rootTaskId ?? frame.taskId,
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

    // Inbox row stays until the daemon streams/returns for this task (at-least-once delivery).
    this.sql.exec(
      "INSERT OR REPLACE INTO offline_inbox (task_id, payload, created_at) VALUES (?, ?, ?)",
      frame.taskId,
      serialized,
      now,
    );

    if (daemons.length > 0) {
      for (const ws of daemons) {
        ws.send(serialized);
      }
      this.broadcastToUi(serialized);
      return { delivered: true, queued: false };
    }

    return { delivered: false, queued: true };
  }

  /** Records an idempotency key for this agent; false when it was already claimed (e.g. an approved tool call already replayed). */
  async claimIdempotencyKey(key: string, taskId: string): Promise<boolean> {
    return this.claimKey(key, taskId, Date.now());
  }

  private claimKey(key: string, taskId: string, now: number): boolean {
    const seen = this.sql
      .exec("SELECT 1 FROM seen_idempotency_keys WHERE idempotency_key = ?", key)
      .toArray();
    if (seen.length > 0) return false;
    // TODO: keys are kept forever; add TTL pruning if DO storage grows.
    this.sql.exec(
      "INSERT INTO seen_idempotency_keys (idempotency_key, task_id, created_at) VALUES (?, ?, ?)",
      key,
      taskId,
      now,
    );
    return true;
  }

  /** Composio tool-router session id for this agent (the Worker holds the project key, not the DO). */
  async getComposioSessionId(): Promise<string | null> {
    return (
      this.sql
        .exec<{ value: string }>("SELECT value FROM agent_meta WHERE key = 'composio_session_id'")
        .toArray()[0]?.value ?? null
    );
  }

  async setComposioSessionId(sessionId: string): Promise<void> {
    this.sql.exec(
      "INSERT OR REPLACE INTO agent_meta (key, value) VALUES ('composio_session_id', ?)",
      sessionId,
    );
  }

  /**
   * Persists a cloud Mastra agent turn/tool event in DO SQLite and fans it out to UI WebSockets.
   */
  async recordCloudTurn(input: {
    threadId: string;
    taskId: string;
    role: ChatMessageRecord["role"];
    senderAgentId: string | null;
    kind: ChatMessageRecord["kind"];
    content: string;
    toolName?: string | null;
    model?: string | null;
  }): Promise<{ messageId: string }> {
    const now = Date.now();
    const messageId = `msg_${crypto.randomUUID()}`;
    this.upsertSession(input.threadId, "mastra", input.model ?? null, null, now);
    this.appendMessage({
      id: messageId,
      threadId: input.threadId,
      taskId: input.taskId,
      role: input.role,
      senderAgentId: input.senderAgentId,
      kind: input.kind,
      content: input.content,
      toolName: input.toolName ?? null,
      createdAt: now,
    });

    if (input.role !== "user") {
      this.broadcastToUi(
        JSON.stringify({
          type: "task.stream",
          taskId: input.taskId,
          threadId: input.threadId,
          agentId: input.senderAgentId ?? "mastra",
          kind: input.kind,
          content: input.content,
          toolName: input.toolName ?? undefined,
          timestamp: now,
        }),
      );
    }

    return { messageId };
  }

  async notifyApprovalRequest(frame: ApprovalRequestFrame): Promise<void> {
    this.broadcastToUi(JSON.stringify(frame));
  }

  async notifyApprovalResolved(frame: ApprovalResolveFrame): Promise<void> {
    const serialized = JSON.stringify(frame);
    for (const ws of this.ctx.getWebSockets("daemon")) {
      ws.send(serialized);
    }
    this.broadcastToUi(serialized);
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
    if (daemons.length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + HEARTBEAT_INTERVAL_MS);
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

    // UI sockets may only heartbeat; every other frame type speaks for the agent's daemon.
    if (frame.type !== "heartbeat.ping" && !this.ctx.getTags(ws).includes("daemon")) {
      ws.send(JSON.stringify({ type: "error", message: "Frame not allowed for this connection" }));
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
        // Inbox row stays until task.result so a daemon crash mid-stream still gets redelivery.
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
        this.sql.exec("DELETE FROM offline_inbox WHERE task_id = ?", frame.taskId);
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
        // Only answer peer tasks this DO actually received; route to the stored asker.
        const taskId = `peer_${frame.correlationId}`;
        const task = this.lookupTask(taskId);
        if (!task?.from_agent_id || !task.agent_id) {
          ws.send(JSON.stringify({ type: "error", message: "Unknown peer correlationId" }));
          break;
        }
        this.sql.exec("DELETE FROM offline_inbox WHERE task_id = ?", taskId);
        const requesterStub = this.env.AGENT_ACTOR.get(
          this.env.AGENT_ACTOR.idFromName(task.from_agent_id),
        );
        await requesterStub.deliverPeerReply({
          ...frame,
          fromAgentId: task.agent_id,
          toAgentId: task.from_agent_id,
        });
        break;
      }

      default:
        break;
    }
  }

  async deliverPeerReply(
    frame: Extract<MeshFrame, { type: "peer.reply" }>,
  ): Promise<void> {
    const pending = this.sql
      .exec(
        "SELECT 1 FROM pending_peer_calls WHERE correlation_id = ? AND status = 'pending' AND to_agent_id = ?",
        frame.correlationId,
        frame.fromAgentId,
      )
      .toArray();
    if (pending.length === 0) return;

    this.sql.exec(
      "UPDATE pending_peer_calls SET status = ?, answer = ?, resolved_at = ? WHERE correlation_id = ?",
      frame.status,
      frame.answer,
      Date.now(),
      frame.correlationId,
    );
    this.emitPeerReply(frame);
  }

  /** Sends a peer.reply to this agent's own daemons and UIs (no validation; internal use). */
  private emitPeerReply(frame: Extract<MeshFrame, { type: "peer.reply" }>): void {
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
    // Provenance comes from storage, never from the daemon-supplied frame.
    const parent = frame.parentTaskId ? this.lookupTask(frame.parentTaskId) : null;
    const askerId = parent?.agent_id ?? frame.fromAgentId;
    const deny = (answer: string) =>
      this.emitPeerReply({
        type: "peer.reply",
        correlationId: frame.correlationId,
        fromAgentId: frame.toAgentId,
        toAgentId: askerId,
        answer,
        status: "denied",
      });

    const hop = decideNextHop(
      parent && parent.agent_id
        ? {
            hopDepth: parent.hop_depth ?? 0,
            rootTaskId: parent.root_task_id ?? frame.parentTaskId!,
          }
        : null,
    );
    if (!hop.ok) {
      deny(hop.reason);
      return;
    }

    const memoryBoundary = await this.findAskGrant(askerId, frame.toAgentId);
    if (!memoryBoundary) {
      deny(`Delegation blocked: no agent grant allows ${askerId} to ask ${frame.toAgentId}.`);
      return;
    }

    const now = Date.now();
    this.sql.exec(
      "INSERT OR REPLACE INTO pending_peer_calls (correlation_id, from_agent_id, to_agent_id, question, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
      frame.correlationId,
      askerId,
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
      fromAgentId: askerId,
      parentTaskId: frame.parentTaskId,
      rootTaskId: hop.rootTaskId,
      hopDepth: hop.hopDepth,
      idempotencyKey: `peer_${frame.correlationId}`,
      prompt: [
        `[Delegated question from teammate agent ${askerId}]`,
        `Memory boundary: ${memoryBoundary} (none = share no memory/history; work_only = share only work context; team_shared = team-shared memory allowed).`,
        frame.question,
        frame.context ? `\nContext:\n${frame.context}` : "",
        `\nReply using reply_to_task with correlationId=${frame.correlationId}.`,
      ].join("\n"),
      provider: "claude",
      metadata: { correlationId: frame.correlationId, memoryBoundary },
    };

    await targetStub.dispatchTask(taskFrame);
  }

  /** Returns the grant's memory boundary if `askerId` may ask `targetId`; null otherwise (fail closed). */
  private async findAskGrant(askerId: string, targetId: string): Promise<string | null> {
    const connectionString = this.env.HYPERDRIVE?.connectionString ?? this.env.DATABASE_URL;
    if (!connectionString) return null;
    const db = createDb(connectionString);
    try {
      // TODO: only direct agent->agent grants; team/user-subject grants are not resolved here.
      // Relational API keeps operators on @agent-mesh/db's drizzle instance (cloud resolves a different copy).
      const rows = await db.query.agentGrants.findMany({
        columns: { scopes: true, memoryBoundary: true },
        where: (g, { and, eq }) =>
          and(
            eq(g.subjectType, "agent"),
            eq(g.subjectId, askerId),
            eq(g.targetType, "agent"),
            eq(g.targetId, targetId),
          ),
      });
      return rows.find((r) => r.scopes.includes("ask"))?.memoryBoundary ?? null;
    } catch (err) {
      console.error("agent_grants lookup failed", err);
      return null;
    } finally {
      await db.$client.end();
    }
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

  private lookupTask(taskId: string): TaskRecordRow | null {
    return (
      this.sql
        .exec<TaskRecordRow>(
          "SELECT agent_id, from_agent_id, hop_depth, root_task_id FROM task_threads WHERE task_id = ?",
          taskId,
        )
        .toArray()[0] ?? null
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
    }
  }

  private broadcastToUi(serialized: string): void {
    for (const ui of this.ctx.getWebSockets("ui")) {
      ui.send(serialized);
    }
  }
}
