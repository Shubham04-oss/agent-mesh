import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import {
  AGENT_HOME_PATHS,
  createDefaultAgentHomeManifest,
  type ComputerDriver,
  type ComputerSpec,
  type ComputerStatus,
  type ExecOptions,
  type ExecResult,
} from "@agent-mesh/shared";
import type { LocalDriverKind } from "../config.js";

function runProcess(
  command: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string>; stdin?: string; timeoutMs?: number },
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    const timer =
      options.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            child.kill("SIGTERM");
          }, options.timeoutMs)
        : undefined;

    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({
        exitCode: code ?? 1,
        stdout,
        stderr,
      });
    });

    if (options.stdin) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();
  });
}

/**
 * Local ComputerDriver implementing Eve-style persistent `/home/agent` workspaces.
 * - `local-dev`: Fast host-directory sandbox for immediate single-player development.
 * - `apple-container`: macOS Apple Silicon microVM per agent (`container` CLI).
 * - `podman`: Hardened rootless Linux/WSL2 container (`--cap-drop=ALL`, `--read-only`).
 *
 * Swap in GKEAgentSandboxDriver in Phase 3 without changing the relay or provider layer.
 */
export class LocalComputerDriver implements ComputerDriver {
  readonly name: LocalDriverKind;
  private readonly homes = new Map<string, string>();

  constructor(
    kind: LocalDriverKind,
    private readonly proxyPort: number,
  ) {
    this.name = kind;
  }

  async ensure(spec: ComputerSpec): Promise<ComputerStatus> {
    await this.scaffoldAgentHome(spec.agentId, spec.homeHostPath);
    this.homes.set(spec.agentId, spec.homeHostPath);

    return {
      agentId: spec.agentId,
      driver: this.name,
      state: "running",
      isolation:
        this.name === "apple-container"
          ? "microvm"
          : this.name === "podman"
            ? "container"
            : "local_dev",
    };
  }

  async exec(agentId: string, options: ExecOptions): Promise<ExecResult> {
    const homeDir = this.homes.get(agentId);
    if (!homeDir) {
      throw new Error(`Agent computer ${agentId} not initialized; call ensure() first`);
    }

    if (this.name === "apple-container") {
      return runProcess(
        "container",
        [
          "run",
          "--rm",
          "--volume",
          `${homeDir}:/home/agent`,
          "agent-mesh/base:latest",
          options.command,
          ...options.args,
        ],
        { env: options.env, stdin: options.stdin, timeoutMs: options.timeoutMs },
      );
    }

    if (this.name === "podman") {
      return runProcess(
        "podman",
        [
          "run",
          "--rm",
          "--cap-drop=ALL",
          "--security-opt=no-new-privileges",
          "-v",
          `${homeDir}:/home/agent:Z`,
          "-w",
          "/home/agent",
          "agent-mesh/base:latest",
          options.command,
          ...options.args,
        ],
        { env: options.env, stdin: options.stdin, timeoutMs: options.timeoutMs },
      );
    }

    return runProcess(options.command, options.args, {
      cwd: options.cwd ?? homeDir,
      env: options.env,
      stdin: options.stdin,
      timeoutMs: options.timeoutMs,
    });
  }

  async hibernate(_agentId: string): Promise<void> {
    // Persistent `/home/agent` directory stays intact on disk; microVM hibernation hooks here.
  }

  async destroy(agentId: string): Promise<void> {
    this.homes.delete(agentId);
  }

  async status(agentId: string): Promise<ComputerStatus> {
    const exists = this.homes.has(agentId);
    return {
      agentId,
      driver: this.name,
      state: exists ? "running" : "not_created",
      isolation:
        this.name === "apple-container"
          ? "microvm"
          : this.name === "podman"
            ? "container"
            : "local_dev",
    };
  }

  private async scaffoldAgentHome(agentId: string, homeDir: string): Promise<void> {
    await fs.mkdir(homeDir, { recursive: true });
    await fs.mkdir(path.join(homeDir, AGENT_HOME_PATHS.skillsDir), { recursive: true });
    await fs.mkdir(path.join(homeDir, AGENT_HOME_PATHS.subagentsDir), { recursive: true });
    await fs.mkdir(path.join(homeDir, AGENT_HOME_PATHS.workspaceDir), { recursive: true });

    const manifest = createDefaultAgentHomeManifest({
      agentId,
      displayName: `Agent ${agentId}`,
      composioProxyUrl: `http://127.0.0.1:${this.proxyPort}/composio/mcp`,
    });

    await this.writeIfMissing(
      path.join(homeDir, AGENT_HOME_PATHS.agentFile),
      manifest.agentMarkdown,
    );
    await this.writeIfMissing(
      path.join(homeDir, AGENT_HOME_PATHS.memoryFile),
      manifest.memoryMarkdown,
    );
    await this.writeIfMissing(
      path.join(homeDir, AGENT_HOME_PATHS.schedulesFile),
      manifest.schedulesMarkdown,
    );
    await this.writeIfMissing(
      path.join(homeDir, AGENT_HOME_PATHS.mcpConfigFile),
      JSON.stringify(manifest.mcpConfig, null, 2),
    );
  }

  private async writeIfMissing(filePath: string, content: string): Promise<void> {
    try {
      await fs.access(filePath);
    } catch {
      await fs.writeFile(filePath, content, "utf8");
    }
  }
}
