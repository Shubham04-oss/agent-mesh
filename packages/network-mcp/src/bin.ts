import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createNetworkMcpServer } from "./server.js";

async function main() {
  const agentId = process.env.AGENT_MESH_AGENT_ID ?? "agent-local-dev";
  const daemonBaseUrl =
    process.env.AGENT_MESH_DAEMON_URL ?? "http://127.0.0.1:4789";

  const server = createNetworkMcpServer({
    agentId,
    daemonBaseUrl,
    currentTaskId: process.env.AGENT_MESH_CURRENT_TASK_ID,
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[network-mcp] fatal:", err);
  process.exit(1);
});
