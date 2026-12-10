import { z } from "zod";

/**
 * Portable Eve-style filesystem layout for every agent's persistent home (/home/agent).
 * Works identically inside a local BYOS microVM, a GKE Agent Sandbox volume,
 * or synced to Cloudflare R2 for cloud Mastra fallback.
 */
export const AGENT_HOME_PATHS = {
  agentFile: "AGENT.md",
  memoryFile: "MEMORY.md",
  schedulesFile: "SCHEDULES.md",
  skillsDir: "skills",
  orgSkillsReadOnlyDir: "skills-ro",
  subagentsDir: "subagents",
  workspaceDir: "workspace",
  mcpConfigFile: "mcp.json",
} as const;

export const McpServerConfigSchema = z.object({
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  type: z.enum(["stdio", "http", "sse"]).optional(),
  url: z.url().optional(),
  env: z.record(z.string(), z.string()).optional(),
  headers: z.record(z.string(), z.string()).optional(),
});

export const AgentMcpManifestSchema = z.object({
  mcpServers: z.record(z.string(), McpServerConfigSchema),
});

export type AgentMcpManifest = z.infer<typeof AgentMcpManifestSchema>;

export interface AgentHomeManifest {
  agentId: string;
  displayName: string;
  agentMarkdown: string;
  memoryMarkdown: string;
  schedulesMarkdown: string;
  mcpConfig: AgentMcpManifest;
}

export function createDefaultAgentHomeManifest(input: {
  agentId: string;
  displayName: string;
  networkMcpCommand?: string;
  /** Daemon ByosCredentialProxy `/composio/mcp` route; the Composio key stays in the cloud. */
  composioProxyUrl?: string;
}): AgentHomeManifest {
  const mcpServers: AgentMcpManifest["mcpServers"] = {
    "agent-mesh-network": {
      command: input.networkMcpCommand ?? "npx",
      args: ["tsx", "packages/network-mcp/src/bin.ts"],
      env: {
        AGENT_MESH_AGENT_ID: input.agentId,
        AGENT_MESH_DAEMON_URL: "http://127.0.0.1:4789",
      },
    },
  };

  if (input.composioProxyUrl) {
    mcpServers["composio-router"] = {
      type: "http",
      url: input.composioProxyUrl,
      // Literal placeholder expanded by the CLI from its env: no token is ever written to disk.
      headers: { Authorization: "Bearer ${AGENT_MESH_SANDBOX_TOKEN}" },
    };
  }

  return {
    agentId: input.agentId,
    displayName: input.displayName,
    agentMarkdown: [
      `# ${input.displayName}`,
      "",
      "## Role",
      "You are a persistent, always-on personal agent operating inside your own isolated workspace (`/home/agent`).",
      "",
      "## Network Rules",
      "- Use `ask_teammate_agent` when a teammate's agent owns the context you need.",
      "- Use `delegate_task` to hand off scoped work to another agent or team bot.",
      "- Always call `request_human_approval` before irreversible external actions (merging PRs, sending external emails, deleting data).",
      "- Record durable lessons and user preferences in `MEMORY.md` and reusable procedures in `skills/`.",
    ].join("\n"),
    memoryMarkdown: [
      "# Persistent Memory",
      "",
      "## User Preferences",
      "- (Updated automatically across sessions)",
      "",
      "## Active Teammates & Peers",
      "- (Discovered via agent_grants)",
    ].join("\n"),
    schedulesMarkdown: [
      "# Schedules & Routines",
      "",
      "Cloud-owned routines are synced from Postgres / Cloudflare Workflows.",
      "Example:",
      "- `0 9 * * 1-5` — Morning standup sync with teammates' agents.",
    ].join("\n"),
    mcpConfig: { mcpServers },
  };
}
