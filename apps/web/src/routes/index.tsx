import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import type { AgentRuntimeType } from "@agent-mesh/shared";

interface AgentCard {
  id: string;
  name: string;
  runtime: AgentRuntimeType;
  provider: string;
}

const DEMO_AGENTS: AgentCard[] = [
  {
    id: "agent-local-dev",
    name: "Personal Agent (Local BYOS)",
    runtime: "local_byos_vm",
    provider: "claude",
  },
  {
    id: "agent-system-triage",
    name: "Org Triage & Digest Bot",
    runtime: "cloudflare_mastra",
    provider: "mastra",
  },
];

export const Route = createFileRoute("/")({
  component: HomePage,
});

function HomePage() {
  const [cloudHealth, setCloudHealth] = useState<string>("checking...");

  useEffect(() => {
    fetch("/api/agents/agent-local-dev/status")
      .then((res) =>
        res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`)),
      )
      .then((data: { online?: boolean; offlineQueueDepth?: number }) => {
        setCloudHealth(
          data.online
            ? `Relay Online (queued: ${data.offlineQueueDepth ?? 0})`
            : `Relay Ready — Local Daemon Offline (queued: ${data.offlineQueueDepth ?? 0})`,
        );
      })
      .catch(() =>
        setCloudHealth("Cloud worker not running yet (run pnpm dev:cloud)"),
      );
  }, []);

  return (
    <main style={{ maxWidth: 920, margin: "0 auto", padding: "40px 24px" }}>
      <header style={{ marginBottom: 32 }}>
        <h1 style={{ fontSize: 28, margin: "0 0 8px" }}>
          Agent Mesh Control Plane
        </h1>
        <p style={{ margin: 0, color: "#9da7b3" }}>
          TanStack Start + Cloudflare Workers + Durable Objects + Mastra + Local
          BYOS MicroVMs
        </p>
        <div
          style={{
            marginTop: 14,
            display: "inline-block",
            padding: "6px 12px",
            borderRadius: 8,
            background: "#161b22",
            border: "1px solid #30363d",
            fontSize: 13,
          }}
        >
          Status: {cloudHealth}
        </div>
      </header>

      <section
        style={{
          display: "grid",
          gap: 16,
          gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
        }}
      >
        {DEMO_AGENTS.map((agent) => (
          <article
            key={agent.id}
            style={{
              padding: 20,
              borderRadius: 12,
              background: "#12161f",
              border: "1px solid #262c36",
            }}
          >
            <div style={{ fontSize: 12, color: "#7d8590", marginBottom: 4 }}>
              {agent.runtime}
            </div>
            <h2 style={{ fontSize: 18, margin: "0 0 8px" }}>{agent.name}</h2>
            <div style={{ fontSize: 13, color: "#9da7b3" }}>
              ID: <code>{agent.id}</code> · Provider:{" "}
              <code>{agent.provider}</code>
            </div>
          </article>
        ))}
      </section>
    </main>
  );
}
