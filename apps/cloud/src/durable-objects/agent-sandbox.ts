import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env.js";

/** Cloudflare-managed image (Node.js 24 on Debian Trixie slim); needs the durable_object scheduling policy. */
export const SANDBOX_IMAGE = "cloudflare/debian-trixie";
export const SANDBOX_WORKDIR = "/workspace";
/** Keeps /workspace across tool calls in one task; an idle instance is billed until this ends. */
export const SANDBOX_INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000;
export const SANDBOX_MAX_TIMEOUT_SECONDS = 60;
export const SANDBOX_MAX_OUTPUT_BYTES = 16 * 1024;

export interface SandboxExecResult {
  exitCode: number;
  output: string;
  truncated: boolean;
  timedOut: boolean;
}

/**
 * One Linux container per agent (addressed by the trusted agentId) on `ctx.container`.
 *
 * AGENTS.md §3: the container is started and exec'd WITHOUT any `env`, so no Worker
 * secrets, API keys, or tokens ever enter it. Internet access is off.
 */
export class AgentSandbox extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // A restarted Durable Object starts without an inactivity timeout; set it again.
    const container = ctx.container;
    if (container?.running) {
      void ctx.blockConcurrencyWhile(() =>
        container.setInactivityTimeout(SANDBOX_INACTIVITY_TIMEOUT_MS),
      );
    }
  }

  private async container(): Promise<Container> {
    const container = this.ctx.container;
    if (!container) throw new Error("Sandbox container is not configured");
    if (!container.running) {
      container.start({
        image: SANDBOX_IMAGE,
        entrypoint: ["sleep", "infinity"],
        enableInternet: false,
      });
      await container.setInactivityTimeout(SANDBOX_INACTIVITY_TIMEOUT_MS);
      await (await container.exec(["mkdir", "-p", SANDBOX_WORKDIR])).exitCode;
    }
    return container;
  }

  async exec(command: string, timeoutSeconds: number): Promise<SandboxExecResult> {
    const seconds = Math.min(Math.max(Math.floor(timeoutSeconds), 1), SANDBOX_MAX_TIMEOUT_SECONDS);
    // `timeout` signals the whole process group, so children of the shell stop too.
    const proc = await (await this.container()).exec(
      ["timeout", "--kill-after=5", String(seconds), "bash", "-c", command],
      { cwd: SANDBOX_WORKDIR, stdout: "pipe", stderr: "combined" },
    );
    const { text, truncated } = await readCapped(proc.stdout, SANDBOX_MAX_OUTPUT_BYTES);
    const exitCode = await proc.exitCode;
    // 124 when the command times out, 137 when `timeout` also had to SIGKILL it.
    return { exitCode, output: text, truncated, timedOut: exitCode === 124 || exitCode === 137 };
  }

  async readFile(path: string): Promise<{ content: string; truncated: boolean }> {
    const proc = await (await this.container()).exec(["cat", "--", path], {
      cwd: SANDBOX_WORKDIR,
      stdout: "pipe",
      stderr: "combined",
    });
    const { text, truncated } = await readCapped(proc.stdout, SANDBOX_MAX_OUTPUT_BYTES);
    if ((await proc.exitCode) !== 0) throw new Error(text.trim() || `Cannot read ${path}`);
    return { content: text, truncated };
  }

  async writeFile(path: string, content: string): Promise<void> {
    // The path is passed as an argument ("$1"), never interpolated into the script.
    const proc = await (await this.container()).exec(
      ["sh", "-c", 'mkdir -p -- "$(dirname -- "$1")" && cat > "$1"', "sh", path],
      {
        cwd: SANDBOX_WORKDIR,
        stdin: new Blob([content]).stream(),
        stdout: "pipe",
        stderr: "combined",
      },
    );
    const { text } = await readCapped(proc.stdout, SANDBOX_MAX_OUTPUT_BYTES);
    if ((await proc.exitCode) !== 0) throw new Error(text.trim() || `Cannot write ${path}`);
  }
}

/** Keeps at most `maxBytes` in memory, then drains (and discards) the rest so the process never blocks. */
export async function readCapped(
  stream: ReadableStream<Uint8Array> | null | undefined,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  if (!stream) return { text: "", truncated: false };
  const kept = new Uint8Array(maxBytes);
  let size = 0;
  let truncated = false;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = maxBytes - size;
    if (value.byteLength > room) truncated = true;
    if (room > 0) {
      const part = value.subarray(0, room);
      kept.set(part, size);
      size += part.byteLength;
    }
  }
  return { text: new TextDecoder().decode(kept.subarray(0, size)), truncated };
}
