# AGENTS.md — Engineering Invariants for Agent Mesh

Read this before editing any file in this repository. Multiple coding agents work in parallel across workspaces; breaking these invariants causes cross-PR conflicts.

Before building or changing UI in `apps/web`, read [`DESIGN.md`](./DESIGN.md) (tokens, components, motion, accessibility floor).

## 1. Storage Boundaries (Strict)
* **AWS Postgres (`packages/db`)** is strictly the relational source of truth:
  * Auth & Tenancy: **WorkOS User Management is the source of truth** for users, organizations and memberships (headless auth in `apps/cloud/src/auth/`). Postgres keeps mirrors keyed by WorkOS ids: `user` (`id` = WorkOS user id), `organization` (`workos_organization_id`), `member` (`id` = WorkOS membership id), written on sign-in and by `POST /api/workos/webhooks` (idempotent via `workos_webhook_events`). Also `team` (`human` | `hybrid` | `agentic`), `team_member`, `invitation`, `sso_provider`. Sessions are WorkOS sealed-session cookies; there are no session/account/verification tables.
  * Mesh Core: `agents`, `team_agent`, `agent_grants`, `routines`, `threads` *(lightweight metadata index only)*, `tasks`, `approvals`, `usage_events`, `tool_connections`, `trigger_subscriptions`, `skills`, `audit_logs`, `daemon_devices`.
* **NEVER add a high-churn `messages` table to Postgres.** All hot chat turns, tool call streams, and CLI `provider_session_id`s live in **Cloudflare `AgentActorDO` SQLite** (`apps/cloud/src/durable-objects/agent-actor.ts`) and cold-archive as JSONL to **Cloudflare R2**.
* Always use existing `pgEnum`s from `packages/db/src/schema/enums.ts`—never introduce untyped status/kind strings. Run `pnpm db:generate` whenever changing `packages/db/src/schema/*`.

## 2. Cloud Inference & AI Gateway (`mandate`)
* **ALL cloud LLM calls MUST route through Cloudflare AI Gateway (`mandate`)** via `resolveAiGatewayUrl()` and `buildAiGatewayHeaders()` in `apps/cloud/src/ai-gateway.ts`.
* Never hardcode direct `api.anthropic.com` / `api.openai.com` calls inside `apps/cloud`.
* Never commit `CF_ACCOUNT_ID`, `CF_AIG_TOKEN`, or provider API keys (repo is **public**).

## 3. Security & Agent-to-Agent Guardrails
* **Zero raw credentials inside agent microVMs:** Local BYOS CLIs (`claude`, `codex`, `gemini`) receive opaque `sbx_*` session tokens pointed at `ByosCredentialProxy` (`apps/daemon/src/proxy.ts`). External SaaS OAuth tokens stay inside Composio's MCP gateway.
* **Delegation loop protection:** Every peer hop MUST increment `hopDepth` and reject requests exceeding `MAX_DELEGATION_HOP_DEPTH` (`5`). Preserve `rootTaskId` and `parentTaskId`.
* **Idempotency:** Every task enqueued from Cloudflare Queues, Workflows, or Composio webhooks MUST set `idempotencyKey`.
* **Memory boundaries:** Respect `agent_grants.memory_boundary` (`none` | `work_only` | `team_shared`) whenever answering delegated teammate prompts.
* **Audit trail:** Write an `audit_logs` row on grant changes, approval decisions, daemon revocations, and SSO/SCIM provisioning events.

## 4. Verification Before Pushing
Every PR or commit must pass cleanly:
```bash
pnpm typecheck
pnpm test
pnpm --filter @agent-mesh/web build
```
