import os from "node:os";
import path from "node:path";

export type LocalDriverKind = "local-dev" | "apple-container" | "podman";

export interface DaemonConfig {
  agentId: string;
  deviceId: string;
  cloudRelayUrl: string;
  deviceToken: string;
  controlPort: number;
  proxyPort: number;
  agentHomeRoot: string;
  driver: LocalDriverKind;
}

function expandHome(input: string): string {
  if (input.startsWith("~/")) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}

export function loadDaemonConfig(): DaemonConfig {
  const driverEnv = process.env.AGENT_COMPUTER_DRIVER ?? "local-dev";
  const driver: LocalDriverKind =
    driverEnv === "apple-container" || driverEnv === "podman"
      ? driverEnv
      : "local-dev";

  return {
    agentId: process.env.AGENT_ID ?? "agent-local-dev",
    deviceId: process.env.DEVICE_ID ?? os.hostname(),
    cloudRelayUrl: process.env.CLOUD_RELAY_URL ?? "ws://localhost:8787",
    deviceToken: process.env.DAEMON_DEVICE_TOKEN ?? "dev-local-token",
    controlPort: Number(process.env.DAEMON_PORT ?? 4789),
    proxyPort: Number(process.env.DAEMON_PROXY_PORT ?? 4790),
    agentHomeRoot: expandHome(
      process.env.AGENT_HOME_ROOT ?? "~/.agent-mesh/agents",
    ),
    driver,
  };
}
