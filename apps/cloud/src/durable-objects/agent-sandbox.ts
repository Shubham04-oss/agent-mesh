import { Files } from "@cloudflare/sandbox";
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env.js";

export const SANDBOX_WORKDIR = "/workspace";
export const SANDBOX_MAX_TIMEOUT_MS = 60_000;
export const SANDBOX_MAX_OUTPUT_BYTES = 16 * 1024;
export const SANDBOX_MAX_WRITE_BYTES = 256 * 1024;

export interface SandboxExecResult {
  exitCode: number | null;
  output: string;
  truncated: boolean;
  timedOut: boolean;
}

/**
 * One Linux container per agent (addressed by the trusted agentId), driven through the
 * Container API on `ctx.container` plus `Files` from `@cloudflare/sandbox`.
 *
 * AGENTS.md §3: the container is started and exec'd WITHOUT any `env`, so no Worker
 * secrets, API keys, or tokens ever enter it. Internet access is off.
 */
export class AgentSandbox extends DurableObject<Env> {
  private container(): Container {
    const container = this.ctx.container;
    if (!container) {
      throw new Error("Sandbox container is not configured");
    }
    if (!container.running) {
      const image = container.images.sandbox;
      if (!image) throw new Error("Sandbox image is not configured");
      container.start({ image, enableInternet: false });
    }
    return container;
  }

  async exec(command: string, timeoutMs: number): Promise<SandboxExecResult> {
    const container = this.container();
    const abort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, Math.min(Math.max(timeoutMs, 1_000), SANDBOX_MAX_TIMEOUT_MS));

    try {
      const proc = await container.exec(["sh", "-c", command], {
        cwd: SANDBOX_WORKDIR,
        stdout: "pipe",
        stderr: "combined",
        signal: abort.signal,
      });
      const { text, truncated } = await readCapped(proc.stdout, SANDBOX_MAX_OUTPUT_BYTES);
      const exitCode = await proc.exitCode.catch(() => null);
      return { exitCode: timedOut ? null : exitCode, output: text, truncated, timedOut };
    } catch (err) {
      if (timedOut) return { exitCode: null, output: "", truncated: false, timedOut: true };
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async readFile(path: string): Promise<{ content: string; truncated: boolean }> {
    const res = await new Files(this.container()).readFile(path, { cwd: SANDBOX_WORKDIR });
    const { text, truncated } = await readCapped(res.body, SANDBOX_MAX_OUTPUT_BYTES);
    return { content: text, truncated };
  }

  async writeFile(path: string, content: string): Promise<void> {
    const files = new Files(this.container());
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    if (dir) await files.mkdir(dir, { cwd: SANDBOX_WORKDIR, recursive: true });
    await files.writeFile(path, content, { cwd: SANDBOX_WORKDIR });
  }
}

/** Keeps at most `maxBytes` in memory, then drains (and discards) the rest so the process never blocks. */
export async function readCapped(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  if (!stream) return { text: "", truncated: false };
  const kept = new Uint8Array(maxBytes);
  let size = 0;
  let truncated = false;
  const reader = stream.getReader();
  try {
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
  } catch {
    // Aborted on timeout: return what was captured.
  }
  return { text: new TextDecoder().decode(kept.subarray(0, size)), truncated };
}
