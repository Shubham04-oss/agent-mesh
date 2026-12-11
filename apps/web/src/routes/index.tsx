import { useCallback, useEffect, useRef, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { avatarOf, type AvatarId } from "../lib/onboarding";
import { auth, describeAuthError, devSignIn } from "../lib/auth-client";
import type {
  AgentRuntimeType,
  ChatMessageRecord,
  MeshFrame,
} from "@agent-mesh/shared";

interface AgentRecord {
  id: string;
  name: string;
  slug: string;
  kind: string;
  ownerUserId?: string | null;
  runtimeType: AgentRuntimeType;
  defaultProvider: "claude" | "codex" | "gemini" | "mastra";
  /** Moon colour chosen in onboarding. */
  avatar?: AvatarId;
  onboardedAt?: string | null;
}

interface AgentLiveStatus {
  online: boolean;
  daemonConnections: number;
  uiConnections: number;
  offlineQueueDepth: number;
  hotThreadCount: number;
}

interface AgentHomeSnapshot {
  agentId: string;
  files: Array<{ path: string; size: number; uploaded?: string }>;
  agentMarkdown: string;
  memoryMarkdown: string;
}

interface GrantRecord {
  id: string;
  subjectType: string;
  subjectId: string;
  targetType: string;
  targetId: string;
  scopes: string[];
  memoryBoundary: string;
}

interface ApprovalRecord {
  id: string;
  taskId: string;
  agentId: string;
  action: string;
  reason: string;
  /** For a call held by the approval policy: the exact call that runs if approved. */
  payload?: { arguments?: unknown } | null;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
}

interface ToolEventEntry {
  kind: "call" | "result";
  toolName: string;
  payload: unknown;
}

export const Route = createFileRoute("/")({
  component: PlaygroundPage,
});

function PlaygroundPage() {
  const navigate = useNavigate();
  const [authUser, setAuthUser] = useState<string | null>(null);
  // Held blank until we know whether this user goes to onboarding instead,
  // so the workspace never flashes before that redirect.
  const [routing, setRouting] = useState(true);
  const [authMsg, setAuthMsg] = useState<string>("Not signed in");
  const [myAgentId, setMyAgentId] = useState<string | null>(null);
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [grants, setGrants] = useState<GrantRecord[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [statuses, setStatuses] = useState<Record<string, AgentLiveStatus>>({});
  const [homeSnapshot, setHomeSnapshot] = useState<AgentHomeSnapshot | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string>("agent-alice");
  const [threadId, setThreadId] = useState<string>("main");
  const [prompt, setPrompt] = useState<string>(
    "Remember in MEMORY.md that I prefer concise bullet updates and we are launching Agent Mesh on Cloudflare this week. Then ask agent-bob for his latest engineering status and summarize.",
  );
  const [streamDraft, setStreamDraft] = useState<string>("");
  const [streamToolEvents, setStreamToolEvents] = useState<ToolEventEntry[]>([]);
  const [liveFrames, setLiveFrames] = useState<MeshFrame[]>([]);
  const [persistedMessages, setPersistedMessages] = useState<ChatMessageRecord[]>([]);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const wsRef = useRef<WebSocket | null>(null);
  const threadIdRef = useRef<string>(threadId);
  threadIdRef.current = threadId;

  const selectedAgent = agents.find((a) => a.id === selectedAgentId);

  const refreshApprovals = useCallback(async () => {
    const res = await fetch("/api/approvals", { credentials: "include" });
    if (!res.ok) return;
    const data = (await res.json()) as { approvals: ApprovalRecord[] };
    setApprovals(data.approvals);
  }, []);

  const loadAgentHome = useCallback(async (agentId: string) => {
    const res = await fetch(
      `/api/agents/${encodeURIComponent(agentId)}/home`,
      { credentials: "include" },
    );
    if (!res.ok) return;
    setHomeSnapshot((await res.json()) as AgentHomeSnapshot);
  }, []);

  const loadPersistedMessages = useCallback(
    async (agentId: string, tid: string) => {
      const res = await fetch(
        `/api/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(tid)}/messages`,
        { credentials: "include" },
      );
      if (!res.ok) return;
      const data = (await res.json()) as { messages: ChatMessageRecord[] };
      setPersistedMessages(data.messages);
    },
    [],
  );

  const refreshFleet = useCallback(
    async (preferMyAgent = false) => {
      let resolvedMyId = myAgentId;
      const meRes = await fetch("/api/me/agent", { credentials: "include" });
      const meData = meRes.ok ? ((await meRes.json()) as { agent: AgentRecord }) : null;
      // A personal agent that hasn't been set up yet goes through onboarding first.
      if (meData?.agent.onboardedAt === null) {
        void navigate({ to: "/welcome", replace: true });
        return;
      }
      setRouting(false);
      if (meData) {
        resolvedMyId = meData.agent.id;
        setMyAgentId(meData.agent.id);
        if (preferMyAgent) {
          setSelectedAgentId(meData.agent.id);
        }
      }

      const res = await fetch("/api/agents", { credentials: "include" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        agents: AgentRecord[];
        grants: GrantRecord[];
      };

      // Always keep the user's single central personal agent first
      const sorted = [...data.agents].sort((a, b) => {
        if (a.id === resolvedMyId) return -1;
        if (b.id === resolvedMyId) return 1;
        return a.name.localeCompare(b.name);
      });
      setAgents(sorted);
      setGrants(data.grants);

      const statusEntries = await Promise.all(
        sorted.map(async (a) => {
          const sRes = await fetch(
            `/api/agents/${encodeURIComponent(a.id)}/status`,
            { credentials: "include" },
          );
          if (!sRes.ok) return null;
          return [a.id, (await sRes.json()) as AgentLiveStatus] as const;
        }),
      );

      const nextStatuses: Record<string, AgentLiveStatus> = {};
      for (const entry of statusEntries) {
        if (entry) nextStatuses[entry[0]] = entry[1];
      }
      setStatuses(nextStatuses);

      const activeId = preferMyAgent && resolvedMyId ? resolvedMyId : selectedAgentId;
      await Promise.all([
        refreshApprovals(),
        loadAgentHome(activeId),
        loadPersistedMessages(activeId, threadIdRef.current),
      ]);
    },
    [myAgentId, selectedAgentId, refreshApprovals, loadAgentHome, loadPersistedMessages],
  );

  // Check the existing session on mount (only load org data once an organization is active)
  useEffect(() => {
    fetch("/api/auth/session", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            user?: { email: string };
            organizationId?: string | null;
          } | null,
        ) => {
          if (!data?.user?.email || !data.organizationId) setRouting(false);
          if (data?.user?.email) {
            setAuthUser(data.user.email);
            if (data.organizationId) {
              setAuthMsg(`Signed in as ${data.user.email}`);
              void refreshFleet(true);
            } else {
              setAuthMsg(
                `Signed in as ${data.user.email} — click "Re-sync Dev Org" to activate workspace`,
              );
            }
          }
        },
      )
      .catch(() => {
        setRouting(false);
        setAuthMsg("Cloud worker unreachable (run pnpm dev:cloud)");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Refresh home + thread history whenever selected agent or threadId changes
  useEffect(() => {
    if (!authUser || !selectedAgentId) return;
    void loadAgentHome(selectedAgentId);
    void loadPersistedMessages(selectedAgentId, threadId);
  }, [authUser, selectedAgentId, threadId, loadAgentHome, loadPersistedMessages]);

  // Keep live UI WebSocket connected to selectedAgentId's Durable Object (never torn down on threadId edits)
  useEffect(() => {
    if (!authUser || !selectedAgentId) return;

    let closedByCleanup = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closedByCleanup) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${proto}//${window.location.host}/ws/agent/${encodeURIComponent(selectedAgentId)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!closedByCleanup) setWsConnected(true);
      };
      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null;
        if (!closedByCleanup) {
          setWsConnected(false);
          reconnectTimer = setTimeout(connect, 2500);
        }
      };
      ws.onmessage = (evt) => {
        try {
          const frame = JSON.parse(String(evt.data)) as MeshFrame;
          setLiveFrames((prev) => [frame, ...prev].slice(0, 50));
          if (
            frame.type === "approval.request" ||
            frame.type === "approval.resolve"
          ) {
            void refreshApprovals();
          }
          void loadPersistedMessages(selectedAgentId, threadIdRef.current);
        } catch {
          // ignore non-JSON frames
        }
      };
    };

    connect();

    return () => {
      closedByCleanup = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
      setWsConnected(false);
    };
  }, [authUser, selectedAgentId, loadPersistedMessages, refreshApprovals]);

  async function quickDevSignIn() {
    setBusy(true);
    setAuthMsg("Signing into your central personal agent...");
    try {
      const email = "alice@acme.local";

      // Development-only sign-in (no WorkOS); 404 on any other environment.
      const { error } = await devSignIn({ email, name: "Alice Founder" });
      if (error) {
        setAuthMsg(`Dev sign-in failed: ${describeAuthError(error)}`);
        return;
      }

      await fetch("/api/dev/join-demo-org", {
        method: "POST",
        credentials: "include",
      });
      await auth.setActiveOrganization("org-demo");

      setAuthUser(email);
      setAuthMsg(`Signed in as ${email} (Acme AI · org-demo)`);
      await refreshFleet(true);
    } finally {
      setBusy(false);
    }
  }

  async function streamAgentChat() {
    if (!prompt.trim() || !selectedAgentId) return;
    setBusy(true);
    setStreamDraft("");
    setStreamToolEvents([]);
    setAuthMsg(`Streaming response from ${selectedAgent?.name ?? selectedAgentId}...`);

    try {
      const res = await fetch(
        `/api/agents/${encodeURIComponent(selectedAgentId)}/chat?stream=true`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "text/event-stream",
          },
          credentials: "include",
          body: JSON.stringify({ prompt, threadId }),
        },
      );

      if (!res.ok || !res.body) {
        setAuthMsg(`Chat failed (${res.status}): ${await res.text()}`);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";

        for (const block of events) {
          const dataLine = block
            .split("\n")
            .find((line) => line.startsWith("data:"));
          if (!dataLine) continue;
          const payload = JSON.parse(dataLine.slice(5).trim()) as {
            type: string;
            delta?: string;
            toolName?: string;
            args?: unknown;
            result?: unknown;
            usage?: { inputTokens: number; outputTokens: number };
            message?: string;
          };

          if (payload.type === "text" && payload.delta) {
            setStreamDraft((prev) => prev + payload.delta);
          } else if (payload.type === "tool_call") {
            setStreamToolEvents((prev) => [
              ...prev,
              {
                kind: "call",
                toolName: payload.toolName ?? "tool",
                payload: payload.args ?? {},
              },
            ]);
          } else if (payload.type === "tool_result") {
            setStreamToolEvents((prev) => [
              ...prev,
              {
                kind: "result",
                toolName: payload.toolName ?? "tool",
                payload: payload.result ?? {},
              },
            ]);
          } else if (payload.type === "done") {
            setAuthMsg(
              `Turn complete · ${selectedAgent?.name ?? selectedAgentId} (in=${payload.usage?.inputTokens ?? 0}, out=${payload.usage?.outputTokens ?? 0} tokens)`,
            );
          } else if (payload.type === "error") {
            setAuthMsg(`Error: ${payload.message ?? "unknown error"}`);
          }
        }
      }

      await refreshFleet(false);
    } finally {
      setBusy(false);
    }
  }

  async function triggerCloudRoutine() {
    setBusy(true);
    try {
      const res = await fetch("/api/routines/trigger", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          routineId: "routine-morning-standup",
          agentId: selectedAgentId,
          prompt:
            "Run morning standup sync: inspect org agents, ask agent-bob for updates, and summarize blockers.",
          offlinePolicy: "cloud_fallback",
          provider: "mastra",
        }),
      });
      const data = await res.json();
      setAuthMsg(
        res.ok
          ? `Started Cloudflare Workflow ${data.workflowInstanceId}`
          : `Routine failed: ${JSON.stringify(data)}`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function decideApproval(
    approvalId: string,
    decision: "approved" | "rejected",
  ) {
    setBusy(true);
    try {
      const res = await fetch(
        `/api/approvals/${encodeURIComponent(approvalId)}/decide`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ decision }),
        },
      );
      setAuthMsg(
        res.ok
          ? `Approval ${approvalId.slice(0, 12)} marked ${decision}`
          : `Approval update failed: ${await res.text()}`,
      );
      await refreshApprovals();
    } finally {
      setBusy(false);
    }
  }

  const isViewingMyAgent = Boolean(myAgentId && selectedAgentId === myAgentId);

  if (routing) {
    return (
      <p role="status" aria-busy="true" className="sr-only">
        Loading
      </p>
    );
  }

  return (
    <main style={{ maxWidth: 1120, margin: "0 auto", padding: "28px 24px" }}>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 16,
          marginBottom: 20,
        }}
      >
        <div>
          <h1 style={{ fontSize: 26, margin: "0 0 6px" }}>Agent Mesh</h1>
          <p style={{ margin: 0, color: "#9da7b3", fontSize: 14 }}>
            One Central Always-On Personal Agent per Account · Cloudflare AI
            Gateway (<code>mandate</code>) · Durable Objects SQLite + R2 Memory
          </p>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <button
            onClick={() => void quickDevSignIn()}
            disabled={busy}
            style={{
              padding: "9px 14px",
              borderRadius: 8,
              border: "1px solid #388bfd",
              background: "#1f6feb",
              color: "#fff",
              cursor: "pointer",
              fontWeight: 600,
            }}
          >
            {authUser ? "Re-sync Workspace" : "1-Click Sign In (Alice)"}
          </button>
          <button
            onClick={() => void refreshFleet(false)}
            disabled={!authUser || busy}
            style={{
              padding: "9px 14px",
              borderRadius: 8,
              border: "1px solid #30363d",
              background: "#161b22",
              color: "#e6edf3",
              cursor: "pointer",
            }}
          >
            Refresh
          </button>
        </div>
      </header>

      <div
        style={{
          marginBottom: 18,
          padding: "10px 14px",
          borderRadius: 8,
          background: "#161b22",
          border: "1px solid #30363d",
          fontSize: 13,
          display: "flex",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <span>{authMsg}</span>
        <span style={{ color: wsConnected ? "#3fb950" : "#8b949e" }}>
          DO WebSocket ({selectedAgentId}):{" "}
          {wsConnected ? "Live" : "reconnecting..."}
        </span>
      </div>

      {/* Central Agent + Connected Mesh Peers */}
      <section
        style={{
          display: "grid",
          gap: 12,
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
          marginBottom: 22,
        }}
      >
        {agents.map((agent) => {
          const st = statuses[agent.id];
          const selected = agent.id === selectedAgentId;
          const isMine = agent.id === myAgentId;
          return (
            <button
              key={agent.id}
              onClick={() => setSelectedAgentId(agent.id)}
              style={{
                textAlign: "left",
                padding: 15,
                borderRadius: 12,
                background: selected ? "#162032" : "#12161f",
                border: selected
                  ? "1px solid #388bfd"
                  : isMine
                    ? "1px solid #238636"
                    : "1px solid #262c36",
                color: "#e6edf3",
                cursor: "pointer",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: 11,
                  color: "#8b949e",
                  marginBottom: 6,
                }}
              >
                <span style={{ color: isMine ? "#3fb950" : "#8b949e", fontWeight: isMine ? 700 : 400 }}>
                  {isMine ? "★ MY CENTRAL AGENT" : agent.kind.toUpperCase()}
                </span>
                <span style={{ color: "#a371f7" }}>ALWAYS-ON WEB</span>
              </div>
              <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 4, display: "flex", alignItems: "center", gap: 8 }}>
                {agent.avatar ? <AgentMoon avatar={agent.avatar} /> : null}
                {agent.name}
              </div>
              <div style={{ fontSize: 12, color: "#9da7b3" }}>
                <code>{agent.id}</code> · threads: {st?.hotThreadCount ?? 0}
              </div>
            </button>
          );
        })}
      </section>

      {/* Unified Personal Agent Chat */}
      <section
        style={{
          padding: 18,
          borderRadius: 12,
          background: "#12161f",
          border: "1px solid #262c36",
          marginBottom: 22,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            marginBottom: 10,
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <strong>
            {isViewingMyAgent ? "Your Central Personal Agent" : "Inspecting Mesh Peer"}:{" "}
            {selectedAgent?.name ?? selectedAgentId}
          </strong>
          <label style={{ fontSize: 12, color: "#9da7b3" }}>
            Thread:{" "}
            <input
              value={threadId}
              onChange={(e) => setThreadId(e.target.value)}
              style={{
                background: "#0b0d12",
                color: "#e6edf3",
                border: "1px solid #30363d",
                borderRadius: 6,
                padding: "4px 8px",
                marginLeft: 6,
              }}
            />
          </label>
        </div>

        <textarea
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && authUser && !busy) {
              e.preventDefault();
              void streamAgentChat();
            }
          }}
          placeholder="Ask your personal agent anything, teach it preferences for MEMORY.md, or have it ask a teammate's agent..."
          style={{
            width: "100%",
            boxSizing: "border-box",
            background: "#0b0d12",
            color: "#e6edf3",
            border: "1px solid #30363d",
            borderRadius: 8,
            padding: 10,
            fontFamily: "inherit",
            marginBottom: 10,
          }}
        />

        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <button
            onClick={() => void streamAgentChat()}
            disabled={!authUser || busy}
            style={{
              padding: "8px 16px",
              borderRadius: 8,
              border: "1px solid #8957e5",
              background: "#6e40c9",
              color: "#fff",
              cursor: "pointer",
              fontWeight: 600,
            }}
          >
            {busy ? "Streaming..." : "Send Message (Live SSE)"}
          </button>
          <button
            onClick={() => void triggerCloudRoutine()}
            disabled={!authUser || busy}
            style={{
              padding: "8px 14px",
              borderRadius: 8,
              border: "1px solid #30363d",
              background: "#161b22",
              color: "#e6edf3",
              cursor: "pointer",
            }}
          >
            Trigger CF Workflow Routine
          </button>
          <button
            onClick={() => {
              void loadPersistedMessages(selectedAgentId, threadId);
              void loadAgentHome(selectedAgentId);
            }}
            disabled={!authUser}
            style={{
              padding: "8px 14px",
              borderRadius: 8,
              border: "1px solid #30363d",
              background: "#161b22",
              color: "#e6edf3",
              cursor: "pointer",
            }}
          >
            Reload History & Memory
          </button>
        </div>

        {(streamDraft || streamToolEvents.length > 0) && (
          <div
            style={{
              marginTop: 14,
              padding: 14,
              borderRadius: 8,
              background: "#0b0d12",
              border: "1px solid #388bfd",
              fontSize: 13,
            }}
          >
            {streamToolEvents.length > 0 && (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  marginBottom: 12,
                }}
              >
                {streamToolEvents.map((ev, i) => (
                  <details
                    key={i}
                    style={{
                      background: "#12161f",
                      border: "1px solid #262c36",
                      borderRadius: 6,
                      padding: "6px 10px",
                      fontSize: 12,
                    }}
                  >
                    <summary
                      style={{
                        cursor: "pointer",
                        color: ev.kind === "call" ? "#a371f7" : "#3fb950",
                        fontFamily: "ui-monospace, monospace",
                      }}
                    >
                      {ev.kind === "call" ? "→ call" : "← result"} {ev.toolName}
                    </summary>
                    <pre
                      style={{
                        margin: "8px 0 0",
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                        color: "#c9d1d9",
                        fontSize: 11,
                        maxHeight: 220,
                        overflow: "auto",
                      }}
                    >
                      {JSON.stringify(ev.payload, null, 2)}
                    </pre>
                  </details>
                ))}
              </div>
            )}
            <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.55 }}>
              {streamDraft || "(waiting for agent response...)"}
            </div>
          </div>
        )}
      </section>

      {/* Human Approvals Inbox */}
      {approvals.length > 0 && (
        <section
          style={{
            padding: 16,
            borderRadius: 12,
            background: "#12161f",
            border: "1px solid #d29922",
            marginBottom: 22,
          }}
        >
          <h3 style={{ margin: "0 0 10px", fontSize: 15 }}>
            Human Approvals Inbox (
            {approvals.filter((a) => a.status === "pending").length} pending)
          </h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {approvals.map((appr) => (
              <div
                key={appr.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                  padding: 10,
                  borderRadius: 8,
                  background: "#0b0d12",
                  border: "1px solid #21262d",
                  fontSize: 13,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <strong>{appr.action}</strong> · <code>{appr.agentId}</code> ·{" "}
                  <span style={{ color: "#9da7b3" }}>{appr.reason}</span>
                  {appr.payload?.arguments !== undefined && (
                    <pre
                      style={{
                        margin: "6px 0 0",
                        whiteSpace: "pre-wrap",
                        overflowWrap: "anywhere",
                        color: "#c9d1d9",
                        fontSize: 12,
                      }}
                    >
                      {JSON.stringify(appr.payload.arguments, null, 2).slice(0, 800)}
                    </pre>
                  )}
                </div>
                {appr.status === "pending" ? (
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      onClick={() => void decideApproval(appr.id, "approved")}
                      disabled={busy}
                      style={{
                        padding: "5px 10px",
                        borderRadius: 6,
                        border: "1px solid #238636",
                        background: "#238636",
                        color: "#fff",
                        cursor: "pointer",
                      }}
                    >
                      Approve
                    </button>
                    <button
                      onClick={() => void decideApproval(appr.id, "rejected")}
                      disabled={busy}
                      style={{
                        padding: "5px 10px",
                        borderRadius: 6,
                        border: "1px solid #da3633",
                        background: "#da3633",
                        color: "#fff",
                        cursor: "pointer",
                      }}
                    >
                      Reject
                    </button>
                  </div>
                ) : (
                  <span
                    style={{
                      fontSize: 12,
                      color: appr.status === "approved" ? "#3fb950" : "#f85149",
                    }}
                  >
                    {appr.status.toUpperCase()}
                  </span>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Persistent Memory (R2) + DO SQLite History + Peer Grants */}
      <section
        style={{
          display: "grid",
          gap: 16,
          gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
        }}
      >
        <div
          style={{
            padding: 16,
            borderRadius: 12,
            background: "#12161f",
            border: "1px solid #262c36",
          }}
        >
          <h3 style={{ margin: "0 0 10px", fontSize: 15 }}>
            DO SQLite Thread History ({persistedMessages.length})
          </h3>
          {persistedMessages.length === 0 ? (
            <p style={{ color: "#8b949e", fontSize: 13 }}>
              No messages yet for <code>{threadId}</code>.
            </p>
          ) : (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                maxHeight: 420,
                overflow: "auto",
              }}
            >
              {persistedMessages.map((m) => (
                <div
                  key={m.id}
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    background: "#0b0d12",
                    border: "1px solid #21262d",
                    fontSize: 13,
                  }}
                >
                  <div style={{ fontSize: 11, color: "#8b949e", marginBottom: 4 }}>
                    <strong>{m.role}</strong> · {m.kind}
                    {m.toolName ? ` (${m.toolName})` : ""}
                    {m.senderAgentId ? ` · from ${m.senderAgentId}` : ""}
                  </div>
                  <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                    {m.content}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div
            style={{
              padding: 16,
              borderRadius: 12,
              background: "#12161f",
              border: "1px solid #262c36",
            }}
          >
            <h3 style={{ margin: "0 0 8px", fontSize: 15 }}>
              Persistent Memory &amp; Home (R2 · {homeSnapshot?.files.length ?? 0} files)
            </h3>
            {homeSnapshot && homeSnapshot.files.length > 0 && (
              <div
                style={{
                  display: "flex",
                  gap: 6,
                  flexWrap: "wrap",
                  marginBottom: 10,
                }}
              >
                {homeSnapshot.files.map((f) => (
                  <span
                    key={f.path}
                    style={{
                      fontSize: 11,
                      padding: "2px 8px",
                      borderRadius: 999,
                      background: "#0b0d12",
                      border: "1px solid #30363d",
                      color: "#9da7b3",
                    }}
                  >
                    {f.path} ({f.size}B)
                  </span>
                ))}
              </div>
            )}
            <pre
              style={{
                margin: 0,
                padding: 10,
                borderRadius: 8,
                background: "#0b0d12",
                border: "1px solid #21262d",
                fontSize: 12,
                whiteSpace: "pre-wrap",
                maxHeight: 220,
                overflow: "auto",
                color: "#c9d1d9",
              }}
            >
              {homeSnapshot?.memoryMarkdown ||
                "// Sign in to load your agent's persistent R2 MEMORY.md..."}
            </pre>
          </div>

          <div
            style={{
              padding: 16,
              borderRadius: 12,
              background: "#12161f",
              border: "1px solid #262c36",
            }}
          >
            <h3 style={{ margin: "0 0 10px", fontSize: 15 }}>
              Peer Grants ({grants.length}) &amp; Live WS Frames ({liveFrames.length})
            </h3>
            <div style={{ marginBottom: 12 }}>
              {grants.map((g) => (
                <div
                  key={g.id}
                  style={{
                    fontSize: 12,
                    color: "#9da7b3",
                    padding: "4px 0",
                    borderBottom: "1px solid #21262d",
                  }}
                >
                  <code>{g.subjectId}</code> → <code>{g.targetId}</code> · scopes:{" "}
                  <code>{g.scopes.join(", ")}</code> · memory:{" "}
                  <code>{g.memoryBoundary}</code>
                </div>
              ))}
            </div>
            <pre
              style={{
                margin: 0,
                padding: 10,
                borderRadius: 8,
                background: "#0b0d12",
                border: "1px solid #21262d",
                fontSize: 11,
                maxHeight: 160,
                overflow: "auto",
              }}
            >
              {liveFrames.length > 0
                ? JSON.stringify(liveFrames, null, 2)
                : "// Connected — waiting for live AgentActorDO WebSocket events..."}
            </pre>
          </div>
        </div>
      </section>
    </main>
  );
}

/** The agent's moon, in the colour chosen in onboarding. */
function AgentMoon({ avatar }: { avatar: AvatarId }) {
  const { moon, tint, name } = avatarOf(avatar);
  return (
    <span
      role="img"
      aria-label={`${name} moon`}
      data-avatar={avatar}
      style={{
        width: 14,
        height: 14,
        borderRadius: "50%",
        flexShrink: 0,
        background: `radial-gradient(circle at 32% 28%, ${tint} 0%, ${moon} 45%, #000000aa 100%)`,
      }}
    />
  );
}
