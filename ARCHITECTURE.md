# Agent Mesh — Architecture & Agent Handoff Guide

## 1. Data & State Split (Postgres Core vs. Durable Object SQLite vs. R2)

| Layer | Store | Tables / State | Role |
| :--- | :--- | :--- | :--- |
| **Relational Core** | **AWS RDS/Aurora Postgres** *(pooled via CF Hyperdrive)* | Better Auth (`user`, `session`, `organization`, `member`, `team`, `team_member`, `sso_provider`), `agents`, `team_agent`, `agent_grants`, `routines`, `threads` *(metadata index)*, `tasks`, `approvals`, `daemon_devices` | Org-wide queries, unified teams, permission graph, approval inbox, billing & audit trail. |
| **Hot Agent Sessions & Chats** | **Cloudflare `AgentActorDO` SQLite** *(up to 10 GB/agent)* | `agent_sessions` (CLI `provider_session_id`), `chat_messages` (turns, peer messages, tool calls/results), `pending_peer_calls`, `offline_inbox` | Sub-ms append-only chat & stream storage co-located with Hibernatable WebSockets to local BYOS daemons and UI. |
| **Cold Archive & Agent Homes** | **Cloudflare R2** *(\$0 egress)* | `agents/<id>/threads/<threadId>.jsonl`, synced `/home/agent` bundles, read-only team skills (`r2_skills_prefix`) | Long-term transcript archive and Local ↔ Cloud VM portability. |

## 2. Unified Team & Permission Model
* **Unified `team` table (`kind`: `human` | `hybrid` | `agentic`):**
  * Humans join via Better Auth's `team_member`; agents join via `team_agent`.
  * Supports both `peer_mesh` and `coordinator` (`lead_agent_id`) orchestration modes plus shared read-only team skills (`r2_skills_prefix`).
* **Polymorphic `agent_grants` (`subjectType: agent | user | team` → `targetType: agent | team`):**
  * Eliminates $N^2$ grant explosion across orgs and enforces explicit `memory_boundary` (`none` | `work_only` | `team_shared`) and `require_approval` (`never` | `external_actions` | `always`).

## 3. Core Architectural Invariants
1. **Cloudflare Owns 24/7 Orchestration:** Schedules, routines, Composio webhook triggers, peer handoffs, and offline queues live in Cloudflare (`AgentActorDO` + `AgentRoutineWorkflow` + `TRIGGERS_QUEUE`).
2. **Zero Raw Credentials Inside MicroVMs:** BYOS CLIs (`claude`, `codex`, `gemini`) receive only opaque `sbx_*` session tokens pointed at the host daemon's `ByosCredentialProxy`. External SaaS OAuth tokens stay inside Composio's managed MCP gateway.
3. **Portable Eve-Style Agent Home (`/home/agent`):** `AGENT.md`, `MEMORY.md`, `SCHEDULES.md`, `skills/`, `skills-ro/`, `subagents/`, and `mcp.json`.
4. **Runtime Independence:** Every agent row declares `runtime_type` (`local_byos_vm` | `cloudflare_mastra` | `cloud_vm`), exposing the exact same `agent-mesh-network` MCP tools.

## 4. Parallel Workstreams for Coding Agents
- **Workstream A (`apps/cloud` + `packages/db`):** Wire Drizzle queries into `/api/agents`, `/api/teams`, `/api/grants`, `/api/routines`, and enforce polymorphic `agent_grants` (resolving user/team/agent membership) inside `AgentActorDO.forwardPeerAsk()`.
- **Workstream B (`apps/daemon` + `packages/providers`):** Stream live stdout/stderr chunks as `task.stream` frames (capturing `providerSessionId` for `--resume`), add `AF_VSOCK` transport for macOS `apple/container`/`libkrun` & Linux Firecracker, and test OAuth `*_BASE_URL` proxy mode against live `claude` and `codex` CLIs.
- **Workstream C (`apps/web` — TanStack Start):** Borrow T3 Code's MIT thread/approval UX patterns—live WebSocket stream viewer (`?role=ui`), approval queue, unified human/hybrid/agentic team manager, and routine scheduler.
- **Workstream D (Phase 3 — Cloud VMs):** Implement `GKEAgentSandboxDriver` (or AWS Firecracker driver) behind `ComputerDriver` in `@agent-mesh/shared` with zero changes to `apps/cloud` or `packages/providers`.
