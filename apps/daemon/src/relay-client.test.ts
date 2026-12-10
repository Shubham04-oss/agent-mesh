import { describe, expect, it } from "vitest";
import type { ComputerDriver, ExecOptions, TaskDispatchFrame } from "@agent-mesh/shared";
import type { DaemonConfig } from "./config.js";
import { ByosCredentialProxy } from "./proxy.js";
import { CloudRelayClient } from "./relay-client.js";

const config: DaemonConfig = {
  agentId: "agent-a",
  deviceId: "dev-1",
  cloudRelayUrl: "ws://unused",
  deviceToken: "t",
  controlPort: 0,
  proxyPort: 0,
  agentHomeRoot: "/tmp/agent-mesh-test",
  driver: "local-dev",
};

const task: TaskDispatchFrame = {
  type: "task.dispatch",
  taskId: "task-1",
  threadId: "thread-1",
  agentId: "agent-a",
  hopDepth: 0,
  prompt: "hi",
  provider: "claude",
};

describe("CloudRelayClient", () => {
  it("runs a redelivered task once, exposes it as the current task, and passes its id to the CLI", async () => {
    const execs: ExecOptions[] = [];
    let finish!: () => void;
    const driver = {
      name: "local-dev",
      ensure: async () => ({}),
      exec: async (_agentId: string, options: ExecOptions) => {
        execs.push(options);
        await new Promise<void>((r) => (finish = r));
        return { exitCode: 0, stdout: "done", stderr: "" };
      },
    } as unknown as ComputerDriver;
    const client = new CloudRelayClient(config, driver, new ByosCredentialProxy());
    const handle = (f: TaskDispatchFrame) =>
      (client as unknown as { handleFrame(f: TaskDispatchFrame): Promise<void> }).handleFrame(f);

    const first = handle(task);
    await new Promise((r) => setTimeout(r, 0));
    expect(client.currentTaskFor("agent-a")).toBe("task-1");
    expect(client.currentTaskFor("agent-b")).toBeUndefined();
    expect(execs[0]?.env?.AGENT_MESH_CURRENT_TASK_ID).toBe("task-1");
    expect(execs[0]?.env?.AGENT_MESH_SANDBOX_TOKEN?.startsWith("sbx_")).toBe(true);

    await handle(task); // redelivered while running: ignored
    finish();
    await first;
    await handle(task); // redelivered after completion: result re-sent, not re-run

    expect(execs).toHaveLength(1);
    expect(client.currentTaskFor("agent-a")).toBeUndefined();
  });
});
