import { useCallback, useEffect, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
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
  runtimeType: AgentRuntimeType;
  defaultProvider: "claude" | "codex" | "gemini" | "mastra";
}

interface AgentLiveStatus {
  online: boolean;
  daemonConnections: number;
  uiConnections: number;
  offlineQueueDepth: number;
  hotThreadCount: number;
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
  status: "pending" | "approved" | "rejected";
  createdAt: string;
}

export const Route = createFileRoute("/")({
  component: PlaygroundPage,
});

function PlaygroundPage() {
  const [authUser, setAuthUser] = useState<string | null>(null);
  const [authMsg, setAuthMsg] = useState<string>("Not signed in");
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [grants, setGrants] = useState<GrantRecord[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [statuses, setStatuses] = useState<Record<string, AgentLiveStatus>>({});
  const [selectedAgentId, setSelectedAgentId] = useState<string>(
    "agent-system-triage",
  );
  const [threadId, setThreadId] = useState<string>("playground-thread-1");
  const [prompt, setPrompt] = useState<string>(
    "Inspect all agents in this org, see who is online, and tell me the current status.",
  );
  const [streamDraft, setStreamDraft] = useState<string>("");
  const [streamToolLog, setStreamToolLog] = useState<string[]>([]);
  const [liveFrames, setLiveFrames] = useState<MeshFrame[]>([]);
  const [persistedMessages, setPersistedMessages] = useState<
    ChatMessageRecord[]
  >([]);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const wsRef = useRef<WebSocket | null>(null);

  const selectedAgent = agents.find((a) => a.id === selectedAgentId);
  const isCloudMastra = selectedAgent?.runtimeType === "cloudflare_mastra";

  const refreshApprovals = useCallback(async () => {
    const res = await fetch("/api/approvals", { credentials: "include" });
    if (!res.ok) return;
    const data = (await res.json()) as { approvals: ApprovalRecord[] };
    setApprovals(data.approvals);
  }, []);

  const refreshFleet = useCallback(async () => {
    const res = await fetch("/api/agents", { credentials: "include" });
    if (!res.ok) return;
    const data = (await res.json()) as {
      agents: AgentRecord[];
      grants: GrantRecord[];
    };
    setAgents(data.agents);
    setGrants(data.grants);

    const statusEntries = await Promise.all(
      data.agents.map(async (a) => {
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
    await refreshApprovals();
  }, [refreshApprovals]);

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

  // Check existing Better Auth session on mount
  useEffect(() => {
    fetch("/api/auth/get-session", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { user?: { email: string } } | null) => {
        if (data?.user?.email) {
          setAuthUser(data.user.email);
          setAuthMsg(`Signed in as ${data.user.email} (org-demo)`);
          void refreshFleet();
        }
      })
      .catch(() => setAuthMsg("Cloud worker unreachable (run pnpm dev:cloud)"));
  }, [refreshFleet]);

  // Connect live UI WebSocket to selected agent's Durable Object when signed in
  useEffect(() => {
    if (!authUser || !selectedAgentId) return;

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}/ws/agent/${encodeURIComponent(selectedAgentId)}`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      setWsConnected(true);
      void loadPersistedMessages(selectedAgentId, threadId);
    };
    ws.onclose = () => setWsConnected(false);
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
        void loadPersistedMessages(selectedAgentId, threadId);
      } catch {
        // ignore non-JSON frames
      }
    };

    return () => {
      ws.close();
      wsRef.current = null;
      setWsConnected(false);
    };
  }, [authUser, selectedAgentId, threadId, loadPersistedMessages, refreshApprovals]);

  async function quickDevSignIn() {
    setBusy(true);
    setAuthMsg("Signing into playground...");
    try {
      const email = "alice@acme.local";
      const password = "playground-password-123";

      let res = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email, password }),
      });

      if (!res.ok) {
        res = await fetch("/api/auth/sign-up/email", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ name: "Alice Founder", email, password }),
        });
      }

      if (!res.ok) {
        setAuthMsg(`Auth failed (${res.status}): ${await res.text()}`);
        return;
      }

      await fetch("/api/dev/join-demo-org", {
        method: "POST",
        credentials: "include",
      });

      await fetch("/api/auth/organization/set-active", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ organizationId: "org-demo" }),
      });

      setAuthUser(email);
      setAuthMsg(`Signed in as ${email} (Acme AI · org-demo)`);
      await refreshFleet();
      await loadPersistedMessages(selectedAgentId, threadId);
    } finally {
      setBusy(false);
    }
  }

  async function streamMastraChat() {
    if (!prompt.trim()) return;
    setBusy(true);
    setStreamDraft("");
    setStreamToolLog([]);
    setAuthMsg(`Streaming Mastra response from ${selectedAgentId}...`);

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
        setAuthMsg(`Mastra chat failed (${res.status}): ${await res.text()}`);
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
            setStreamToolLog((prev) => [
              ...prev,
              `→ call ${payload.toolName}(${JSON.stringify(payload.args)})`,
            ]);
          } else if (payload.type === "tool_result") {
            setStreamToolLog((prev) => [
              ...prev,
              `← result ${payload.toolName}: ${JSON.stringify(payload.result).slice(0, 180)}`,
            ]);
          } else if (payload.type === "done") {
            setAuthMsg(
              `Mastra turn complete (in=${payload.usage?.inputTokens ?? 0}, out=${payload.usage?.outputTokens ?? 0} tokens)`,
            );
          } else if (payload.type === "error") {
            setAuthMsg(`Mastra error: ${payload.message ?? "unknown error"}`);
          }
        }
      }

      await refreshFleet();
      await loadPersistedMessages(selectedAgentId, threadId);
    } finally {
      setBusy(false);
    }
  }

  async function dispatchLocalTask() {
    if (!prompt.trim()) return;
    setBusy(true);
    try {
      const taskId = `task_${Date.now()}`;
      const res = await fetch(
        `/api/agents/${encodeURIComponent(selectedAgentId)}/tasks`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            taskId,
            threadId,
            prompt,
            provider: "claude",
          }),
        },
      );
      const data = await res.json();
      setAuthMsg(
        res.ok
          ? `Dispatched ${taskId} (${data.delivered ? "delivered live to daemon" : "queued in DO offline inbox"})`
          : `Dispatch failed: ${JSON.stringify(data)}`,
      );
      await refreshFleet();
      await loadPersistedMessages(selectedAgentId, threadId);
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
            "Run morning standup sync: inspect org agents and delegate updates to agent-bob.",
          offlinePolicy: "cloud_fallback",
          provider: isCloudMastra ? "mastra" : "claude",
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

  return (
    <main style={{ maxWidth: 1120, margin: "0 auto", padding: "32px 24px" }}>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 16,
          marginBottom: 24,
        }}
      >
        <div>
          <h1 style={{ fontSize: 26, margin: "0 0 6px" }}>
            Agent Mesh Playground
          </h1>
          <p style={{ margin: 0, color: "#9da7b3", fontSize: 14 }}>
            Mastra Cloud Agents (AI Gateway <code>mandate</code>) · Cloudflare
            DO + Workflows · Local BYOS MicroVMs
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
            {authUser ? "Re-sync Dev Org" : "1-Click Dev Login (Alice)"}
          </button>
          <button
            onClick={() => void refreshFleet()}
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
            Refresh Fleet
          </button>
        </div>
      </header>

      <div
        style={{
          marginBottom: 20,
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
          {wsConnected ? "LIVE" : "disconnected"}
        </span>
      </div>

      {/* Fleet Cards */}
      <section
        style={{
          display: "grid",
          gap: 14,
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
          marginBottom: 24,
        }}
      >
        {agents.map((agent) => {
          const st = statuses[agent.id];
          const selected = agent.id === selectedAgentId;
          const isCloud = agent.runtimeType === "cloudflare_mastra";
          return (
            <button
              key={agent.id}
              onClick={() => setSelectedAgentId(agent.id)}
              style={{
                textAlign: "left",
                padding: 16,
                borderRadius: 12,
                background: selected ? "#162032" : "#12161f",
                border: selected ? "1px solid #388bfd" : "1px solid #262c36",
                color: "#e6edf3",
                cursor: "pointer",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: 12,
                  color: "#8b949e",
                  marginBottom: 6,
                }}
              >
                <span>{agent.runtimeType}</span>
                <span
                  style={{
                    color: isCloud
                      ? "#a371f7"
                      : st?.online
                        ? "#3fb950"
                        : "#d29922",
                  }}
                >
                  {isCloud
                    ? "✦ CLOUD MASTRA"
                    : st?.online
                      ? "● DAEMON ONLINE"
                      : "○ OFFLINE"}
                </span>
              </div>
              <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 4 }}>
                {agent.name}
              </div>
              <div style={{ fontSize: 12, color: "#9da7b3" }}>
                <code>{agent.id}</code> · {agent.defaultProvider} · queued:{" "}
                {st?.offlineQueueDepth ?? 0} · threads:{" "}
                {st?.hotThreadCount ?? 0}
              </div>
            </button>
          );
        })}
      </section>

      {/* Interactive Console */}
      <section
        style={{
          padding: 18,
          borderRadius: 12,
          background: "#12161f",
          border: "1px solid #262c36",
          marginBottom: 24,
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
            {isCloudMastra
              ? `Cloud Mastra Agent Chat (${selectedAgentId})`
              : `Local BYOS Task Dispatch (${selectedAgentId})`}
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
            onClick={() => void streamMastraChat()}
            disabled={!authUser || busy}
            style={{
              padding: "8px 14px",
              borderRadius: 8,
              border: "1px solid #8957e5",
              background: "#6e40c9",
              color: "#fff",
              cursor: "pointer",
              fontWeight: 600,
            }}
          >
            Stream Mastra Chat (SSE)
          </button>
          <button
            onClick={() => void dispatchLocalTask()}
            disabled={!authUser || busy}
            style={{
              padding: "8px 14px",
              borderRadius: 8,
              border: "1px solid #238636",
              background: "#238636",
              color: "#fff",
              cursor: "pointer",
              fontWeight: 600,
            }}
          >
            Dispatch Local BYOS Task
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
            onClick={() =>
              void loadPersistedMessages(selectedAgentId, threadId)
            }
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
            Reload DO SQLite History
          </button>
        </div>

        {(streamDraft || streamToolLog.length > 0) && (
          <div
            style={{
              marginTop: 14,
              padding: 12,
              borderRadius: 8,
              background: "#0b0d12",
              border: "1px solid #388bfd",
              fontSize: 13,
            }}
          >
            {streamToolLog.length > 0 && (
              <div
                style={{
                  fontSize: 11,
                  color: "#a371f7",
                  marginBottom: 8,
                  fontFamily: "ui-monospace, monospace",
                }}
              >
                {streamToolLog.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            )}
            <div style={{ whiteSpace: "pre-wrap" }}>
              {streamDraft || "(waiting for model text...)"}
            </div>
          </div>
        )}
      </section>

      {/* Approvals Inbox */}
      {approvals.length > 0 && (
        <section
          style={{
            padding: 16,
            borderRadius: 12,
            background: "#12161f",
            border: "1px solid #d29922",
            marginBottom: 24,
          }}
        >
          <h3 style={{ margin: "0 0 10px", fontSize: 15 }}>
            Human Approvals Inbox ({approvals.filter((a) => a.status === "pending").length} pending)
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
                <div>
                  <strong>{appr.action}</strong> · <code>{appr.agentId}</code> ·{" "}
                  <span style={{ color: "#9da7b3" }}>{appr.reason}</span>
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

      {/* Two-Column Live Inspector: DO SQLite Messages + Live Frames & Grants */}
      <section
        style={{
          display: "grid",
          gap: 16,
          gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))",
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
            DO SQLite Chat History ({persistedMessages.length})
          </h3>
          {persistedMessages.length === 0 ? (
            <p style={{ color: "#8b949e", fontSize: 13 }}>
              No messages yet for <code>{threadId}</code>.
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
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
                  <div style={{ whiteSpace: "pre-wrap" }}>{m.content}</div>
                </div>
              ))}
            </div>
          )}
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
            Active Peer Grants ({grants.length}) & Live WS Frames (
            {liveFrames.length})
          </h3>
          <div style={{ marginBottom: 14 }}>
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
              maxHeight: 280,
              overflow: "auto",
            }}
          >
            {liveFrames.length > 0
              ? JSON.stringify(liveFrames, null, 2)
              : "// Waiting for live AgentActorDO WebSocket frames..."}
          </pre>
        </div>
      </section>
    </main>
  );
}
