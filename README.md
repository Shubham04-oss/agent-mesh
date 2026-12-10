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

## Agent tool backends (sandbox, vector memory, document search)

The personal cloud agent (`apps/cloud/src/mastra/tools.ts`) has three optional tool groups. Each tool returns `{ ok: false, error: "... is not configured" }` when its binding is missing, so local dev works without them. Use your own resource names if you change the placeholders in `apps/cloud/wrangler.jsonc`; never commit account IDs or tokens.

1. **Sandbox** (`sandboxExecTool`, `sandboxReadFileTool`, `sandboxWriteFileTool`): Cloudflare Containers (Workers Paid plan) + `@cloudflare/sandbox`. One `AgentSandbox` Durable Object, and so one container, per `agentId`, built from `apps/cloud/sandbox/Dockerfile` (python3 and node, no internet, no env vars). `wrangler deploy` builds and pushes the image, so it needs Docker. The `v2` migration creates the `AgentSandbox` class.
2. **Vector memory** (`rememberTool`, `recallTool`): Workers AI `@cf/qwen/qwen3-embedding-0.6b` (1024 dimensions), always called with `gateway: { id: CF_AI_GATEWAY_ID }` (`mandate`), and Vectorize with one namespace per agent:
   ```bash
   cd apps/cloud
   npx wrangler vectorize create agent-mesh-memory --dimensions=1024 --metric=cosine
   ```
3. **Document search** (`searchDocumentsTool`): an AI Search instance over the `agent-mesh-homes` R2 bucket. Each query is filtered to `agents/<agentId>/home/`. Indexing only `agents/` and excluding the thread archives is an extra safeguard:
   ```bash
   npx wrangler ai-search create agent-mesh-homes-search --type r2 --source agent-mesh-homes \
     --prefix agents/ --exclude-items "agents/*/threads/**"
   ```
   Then route its model calls through the `mandate` gateway: in the dashboard, open **AI Search → agent-mesh-homes-search → Settings** and set **AI Gateway** to `mandate` (instance config field `ai_gateway_id`). Check it with `npx wrangler ai-search get agent-mesh-homes-search`.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the multi-agent engineering guide and Phase 1 → Phase 3 roadmap.
