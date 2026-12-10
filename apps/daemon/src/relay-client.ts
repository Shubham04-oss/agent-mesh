import path from "node:path";
import WebSocket from "ws";
import {
  AGENT_HOME_PATHS,
  MeshFrameSchema,
  type ComputerDriver,
  type MeshFrame,
  type TaskDispatchFrame,
} from "@agent-mesh/shared";
import { getProviderAdapter } from "@agent-mesh/providers";
import type { DaemonConfig } from "./config.js";
import type { ByosCredentialProxy } from "./proxy.js";

/**
 * Maintains a persistent outbound WebSocket connection from the user's machine
 * to their Cloudflare `AgentActorDO` (zero port-forwarding required).
 */
export class CloudRelayClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connected = false;
  /** taskId -> last result frame (null while running). Dedupes at-least-once redelivery. */
  private readonly seenTasks = new Map<string, MeshFrame | null>();
  private readonly runningTasks = new Map<string, string>(); // taskId -> agentId

  constructor(
    private readonly config: DaemonConfig,
    private readonly driver: ComputerDriver,
    private readonly proxy: ByosCredentialProxy,
  ) {}

  isConnected(): boolean {
    return this.connected;
  }

  start(): void {
    this.connect();
  }

  stop(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
    this.connected = false;
  }

  /** The task this agent is running, if exactly one; used to stamp parentTaskId on peer asks. */
  currentTaskFor(agentId: string): string | undefined {
    const ids = [...this.runningTasks].filter(([, a]) => a === agentId).map(([id]) => id);
    return ids.length === 1 ? ids[0] : undefined;
  }

  sendFrame(frame: MeshFrame): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify(frame));
    return true;
  }

  private connect(): void {
    const wsUrl = `${this.config.cloudRelayUrl.replace(/\/$/, "")}/ws/agent/${encodeURIComponent(this.config.agentId)}?role=daemon&token=${encodeURIComponent(this.config.deviceToken)}`;

    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.on("open", () => {
      this.connected = true;
      this.sendFrame({
        type: "daemon.hello",
        agentId: this.config.agentId,
        deviceId: this.config.deviceId,
        providers: ["claude", "codex", "gemini"],
        driver: this.driver.name,
        timestamp: Date.now(),
      });
      console.log(`[daemon] connected to cloud relay for agent=${this.config.agentId}`);
    });

    ws.on("message", async (raw) => {
      try {
        const parsed = MeshFrameSchema.parse(JSON.parse(raw.toString("utf8")));
        await this.handleFrame(parsed);
      } catch (err) {
        console.error("[daemon] failed to process frame:", err);
      }
    });

    ws.on("close", () => {
      this.connected = false;
      this.scheduleReconnect();
    });

    ws.on("error", (err) => {
      console.warn(`[daemon] relay socket warning: ${err.message}`);
      this.connected = false;
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 3000);
  }

  private async handleFrame(frame: MeshFrame): Promise<void> {
    if (frame.type === "heartbeat.ping") {
      this.sendFrame({ type: "heartbeat.pong", timestamp: Date.now() });
      return;
    }

    if (frame.type === "task.dispatch") {
      if (this.seenTasks.has(frame.taskId)) {
        // Redelivered: re-send the result if done (the first one may have been lost), else ignore.
        const result = this.seenTasks.get(frame.taskId);
        if (result) this.sendFrame(result);
        return;
      }
      this.rememberTask(frame.taskId, null);
      await this.executeTask(frame).catch((err) => {
        this.seenTasks.delete(frame.taskId); // failed before producing a result; allow a retry
        throw err;
      });
    }
  }

  private rememberTask(taskId: string, result: MeshFrame | null): void {
    this.seenTasks.set(taskId, result);
    // Map iterates in insertion order, so the first key is the oldest.
    if (this.seenTasks.size > 1000) {
      this.seenTasks.delete(this.seenTasks.keys().next().value!);
    }
  }

  private async executeTask(task: TaskDispatchFrame): Promise<void> {
    const homeDir = path.join(this.config.agentHomeRoot, task.agentId);
    await this.driver.ensure({
      agentId: task.agentId,
      homeHostPath: homeDir,
    });

    const providerKind = task.provider === "mastra" ? "claude" : task.provider;
    const adapter = getProviderAdapter(providerKind);
    const sessionToken = this.proxy.issueSessionToken(task.agentId);
    this.runningTasks.set(task.taskId, task.agentId);

    try {
      const cmd = adapter.buildCommand({
        cwd: homeDir,
        prompt: task.prompt,
        model: task.model,
        mcpConfigPath: path.join(homeDir, AGENT_HOME_PATHS.mcpConfigFile),
        // The cloud only accepts peer asks that name a task it dispatched to this agent.
        // The sbx token is also expanded by the CLI into the composio-router MCP Authorization header.
        extraEnv: { AGENT_MESH_CURRENT_TASK_ID: task.taskId, AGENT_MESH_SANDBOX_TOKEN: sessionToken },
        supervised: this.driver.name === "local-dev",
        proxy: {
          proxyBaseUrl: `http://127.0.0.1:${this.config.proxyPort}`,
          sessionToken,
        },
      });

      const result = await this.driver.exec(task.agentId, {
        command: cmd.command,
        args: cmd.args,
        cwd: homeDir,
        env: cmd.env,
        stdin: cmd.stdinPayload,
        timeoutMs: 10 * 60 * 1000,
      });

      this.sendResult({
        type: "task.result",
        taskId: task.taskId,
        threadId: task.threadId,
        agentId: task.agentId,
        status: result.exitCode === 0 ? "completed" : "failed",
        output: result.stdout.trim(),
        error: result.exitCode === 0 ? undefined : result.stderr.trim(),
        timestamp: Date.now(),
      });
    } catch (err) {
      this.sendResult({
        type: "task.result",
        taskId: task.taskId,
        threadId: task.threadId,
        agentId: task.agentId,
        status: "failed",
        output: "",
        error: err instanceof Error ? err.message : String(err),
        timestamp: Date.now(),
      });
    } finally {
      this.runningTasks.delete(task.taskId);
      this.proxy.revokeSessionToken(sessionToken);
    }
  }

  private sendResult(frame: MeshFrame & { type: "task.result" }): void {
    this.rememberTask(frame.taskId, frame);
    this.sendFrame(frame);
  }
}
