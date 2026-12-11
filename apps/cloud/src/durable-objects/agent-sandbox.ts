import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env.js";

/** Cloudflare-managed image (Node.js 24 on Debian Trixie slim); needs the durable_object scheduling policy. */
export const SANDBOX_IMAGE = "cloudflare/debian-trixie";
export const SANDBOX_WORKDIR = "/workspace";
/** Keeps /workspace across tool calls in one task; an idle instance is billed until this ends. */
export const SANDBOX_INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000;
export const SANDBOX_MAX_TIMEOUT_SECONDS = 60;
export const SANDBOX_MAX_OUTPUT_BYTES = 16 * 1024;

/** After the command exits, how long stdout may stay open before leftover background jobs are killed. */
export const SANDBOX_EXIT_GRACE_MS = 1_000;

export interface SandboxExecResult {
  /** null when the command did not exit before the deadline. */
  exitCode: number | null;
  output: string;
  truncated: boolean;
  timedOut: boolean;
  /** True when background processes still held the output open and were killed. */
  stoppedBackgroundProcesses: boolean;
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
    // `timeout` signals its whole process group, so children of the shell stop too.
    const run = await this.runBounded(
      ["timeout", "--kill-after=5", String(seconds), "bash", "-c", command],
      {},
      (seconds + 6) * 1000,
    );
    const { exitCode } = run;
    return {
      exitCode,
      output: run.text,
      truncated: run.truncated,
      // 124 when the command times out, 137 when `timeout` also had to SIGKILL it.
      timedOut: exitCode === null || exitCode === 124 || exitCode === 137,
      stoppedBackgroundProcesses: run.stoppedEarly,
    };
  }

  async writeFile(path: string, content: string): Promise<void> {
    // The path is passed as an argument ("$1"), never interpolated into the script.
    const run = await this.runBounded(
      ["sh", "-c", 'mkdir -p -- "$(dirname -- "$1")" && cat > "$1"', "sh", path],
      { stdin: new Blob([content]).stream() },
      30_000,
    );
    if (run.exitCode !== 0) throw new Error(run.text.trim() || `Cannot write ${path}`);
  }

  /**
   * Runs one command and returns within `deadlineMs`, or within SANDBOX_EXIT_GRACE_MS of the
   * process exiting. A background job (`node server.js &`, `setsid sleep`) can keep stdout open
   * after the command exits; reading until EOF would then hang the tool call and keep the
   * Durable Object (and the billed container) active. In that case the command's process group
   * is killed and the read is cancelled.
   */
  private async runBounded(
    argv: string[],
    options: Pick<ContainerExecOptions, "stdin">,
    deadlineMs: number,
  ): Promise<{ text: string; truncated: boolean; exitCode: number | null; stoppedEarly: boolean }> {
    const container = await this.container();
    const proc = await container.exec(argv, {
      ...options,
      cwd: SANDBOX_WORKDIR,
      stdout: "pipe",
      stderr: "combined",
    });
    const reader = proc.stdout?.getReader();
    const captured = readCapped(reader, SANDBOX_MAX_OUTPUT_BYTES);

    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const sleep = (ms: number) => new Promise<"timeout">((r) => timers.push(setTimeout(() => r("timeout"), ms)));
    try {
      let exitCode: number | null = null;
      const exited = proc.exitCode.then(
        (code) => {
          exitCode = code;
          return "exited" as const;
        },
        () => "exited" as const,
      );
      const first = await Promise.race([exited, sleep(deadlineMs)]);
      // Past the deadline there is nothing to wait for; after a normal exit, give stdout a short grace.
      const closed =
        first === "exited" &&
        (await Promise.race([captured.then(() => "closed" as const), sleep(SANDBOX_EXIT_GRACE_MS)])) ===
          "closed";
      if (!closed) {
        // GNU `timeout` leads its own process group, so -pid reaches everything the command started
        // (bash's builtin kill: the slim image may not ship /bin/kill).
        await container
          .exec(["bash", "-c", 'kill -KILL -- "-$1" "$1"', "bash", String(proc.pid)])
          .then((p) => p.exitCode)
          .catch(() => undefined);
        await reader?.cancel().catch(() => undefined);
      }
      const { text, truncated } = await captured;
      return { text, truncated, exitCode, stoppedEarly: !closed };
    } finally {
      for (const t of timers) clearTimeout(t);
    }
  }
}

/** Keeps at most `maxBytes` in memory, then drains (and discards) the rest so the process never blocks. */
export async function readCapped(
  reader: ReadableStreamDefaultReader<Uint8Array> | undefined,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  if (!reader) return { text: "", truncated: false };
  const kept = new Uint8Array(maxBytes);
  let size = 0;
  let truncated = false;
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
    // Cancelled after the deadline: keep what was captured.
  }
  return { text: new TextDecoder().decode(kept.subarray(0, size)), truncated };
}
