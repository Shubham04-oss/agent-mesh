# Agent Mesh

An interconnected, always-on network of personal & team AI agents combining:
- **Cloudflare-first Cloud Core (`apps/cloud`):** Hono + **Better Auth** (Orgs/Teams + OIDC/WorkOS-ready) + **Mastra** (cloud system/template agents via Cloudflare AI Gateway) + **Durable Objects** (`AgentActorDO` with Hibernatable WebSockets & `DO Alarms`) + **Cloudflare Workflows** (durable routines & `waitForEvent` peer handoffs) + **Queues** (**Composio** triggers) + **R2** (synced `/home/agent` storage).
- **AWS Backbone (`packages/db`):** RDS/Aurora Postgres (Drizzle ORM, pooled via Cloudflare Hyperdrive) + Amazon Bedrock (Claude inference via CF AI Gateway) + optional AWS EventBridge for heavy AWS-side compute.
- **Local BYOS Agent PCs (`apps/daemon` + `packages/providers` + `packages/network-mcp`):** Per-agent Eve-style `/home/agent` workspace inside a pluggable `ComputerDriver` (`local-dev`, `apple-container` microVM, `podman`, and Phase 3 Cloud VMs), driving official CLIs (`claude`, `codex`, `gemini`) through a host-side BYOS credential proxy.

## Workspace Layout

```text
apps/
  cloud/           Cloudflare Workers: Hono, Better Auth, Mastra, AgentActorDO, Workflows, Queues, Composio
  daemon/          Local BYOS daemon: outbound WS relay, host credential proxy, ComputerDriver
  web/             TanStack Start + Cloudflare Workers control-plane dashboard
packages/
  shared/          Canonical Zod protocol frames, Eve-style /home/agent manifest, ComputerDriver interface
  db/              Drizzle ORM Postgres schema (Better Auth + agents, agent_grants, routines, tasks, approvals)
  providers/       T3 Code-inspired BYOS CLI adapters (Claude Code stream-json, Codex JSON, Gemini CLI)
  network-mcp/     Local MCP server exposing teammate network tools to every CLI inside the VM
templates/
  agent-home/      Portable Eve-style /home/agent template (AGENT.md, MEMORY.md, SCHEDULES.md, skills/, mcp.json)
```

## Quick Start

```bash
cp .env.example .env
cp .env.example apps/cloud/.dev.vars   # read by `wrangler dev`; keeps ENVIRONMENT=development locally
pnpm install
pnpm typecheck
pnpm test
```

Run services locally in separate terminals:
```bash
pnpm dev:cloud   # Cloudflare Workers + AgentActorDO + Workflows on http://localhost:8787
pnpm dev:daemon  # Local BYOS daemon + credential proxy on http://localhost:4789
pnpm dev:web     # Control-plane dashboard on http://localhost:5173
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the multi-agent engineering guide and Phase 1 → Phase 3 roadmap.
