export interface ComputerSpec {
  agentId: string;
  homeHostPath: string;
  orgSkillsReadOnlyPath?: string;
  workspaceMounts?: Array<{
    hostPath: string;
    guestPath: string;
    mode: "ro" | "rw";
  }>;
  env?: Record<string, string>;
  cpuCores?: number;
  memoryMb?: number;
  enableVirtualDisplay?: boolean;
}

export interface ExecOptions {
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  stdin?: string;
  timeoutMs?: number;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface ComputerStatus {
  agentId: string;
  driver: string;
  state: "running" | "hibernated" | "stopped" | "not_created";
  isolation: "microvm" | "container" | "local_dev";
  displayUrl?: string;
}

/**
 * Unified abstraction for an agent's persistent "personal computer".
 * Phase 1: LocalMicroVMDriver (apple/container, podman/docker, or local-dev)
 * Phase 3: GKEAgentSandboxDriver (GCP) or FirecrackerDriver (AWS)
 */
export interface ComputerDriver {
  readonly name: string;
  ensure(spec: ComputerSpec): Promise<ComputerStatus>;
  exec(agentId: string, options: ExecOptions): Promise<ExecResult>;
  hibernate(agentId: string): Promise<void>;
  destroy(agentId: string): Promise<void>;
  status(agentId: string): Promise<ComputerStatus>;
}
