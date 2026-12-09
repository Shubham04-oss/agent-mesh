# Agent Mesh — Architecture & Agent Handoff Guide

## 1. Core Architectural Invariants
1. **Cloudflare Owns 24/7 Orchestration:** All schedules, routines, Composio webhook triggers, peer handoffs, and offline queues live in Cloudflare (`AgentActorDO` + `AgentRoutineWorkflow` + `TRIGGERS_QUEUE`), never solely on a sleeping laptop.
2. **AWS Postgres Is the Single Source of Truth:** Better Auth (`user`, `session`, `organization`, `member`, `team`, `sso_provider` with `workos_organization_id`) and mesh state (`agents`, `agent_grants`, `routines`, `threads`, `tasks`, `approvals`, `daemon_devices`) live in AWS RDS/Aurora Postgres pooled via Cloudflare Hyperdrive.
3. **Zero Raw Credentials Inside MicroVMs:** BYOS CLIs (`claude`, `codex`, `gemini`) run inside each agent's isolated computer with opaque `sbx_*` session tokens pointed at the host daemon's `ByosCredentialProxy`. External SaaS OAuth tokens (Slack, Gmail, Linear, GitHub) live inside Composio's managed MCP gateway.
4. **Portable Eve-Style Agent Home (`/home/agent`):** Every agent's identity (`AGENT.md`), persistent memory (`MEMORY.md`), schedules (`SCHEDULES.md`), skills (`skills/`), and MCP config (`mcp.json`) are plain files synced to Cloudflare R2—making Local BYOS ↔ Cloud VM migration seamless.
5. **Runtime Independence:** Every agent in Postgres has a `runtime_type` (`local_byos_vm` | `cloudflare_mastra` | `cloud_vm`). The cloud relay does not care where the agent runs; all runtimes expose the same `agent-mesh-network` MCP tools.

## 2. Parallel Workstreams for Coding Agents
- **Workstream A (`apps/cloud` + `packages/db`):** Wire Drizzle queries into `/api/agents`, `/api/grants`, `/api/routines`, and Better Auth PKCE/Device flow; enforce `agent_grants` inside `AgentActorDO.forwardPeerAsk()`.
- **Workstream B (`apps/daemon` + `packages/providers`):** Upgrade `LocalComputerDriver` to stream live stdout/stderr chunks as `task.stream` frames, add `AF_VSOCK` transport for macOS `apple/container` / `libkrun` & Linux Firecracker, and test OAuth `*_BASE_URL` proxy mode against live `claude` and `codex` CLIs.
- **Workstream C (`apps/web`):** Borrow T3 Code's MIT thread/approval UX patterns—live WebSocket stream viewer (`?role=ui`), approval queue, agent grant graph editor, and routine scheduler.
- **Workstream D (Phase 3 — Cloud VMs):** Implement `GKEAgentSandboxDriver` (or AWS Firecracker driver) behind `ComputerDriver` in `@agent-mesh/shared` with zero changes to `apps/cloud` or `packages/providers`.
