# Per-agent sandbox image for AgentSandbox (apps/cloud/src/durable-objects/agent-sandbox.ts).
# `@cloudflare/sandbox` Files needs the matching sandbox-shim at /usr/local/bin/sandbox-shim;
# keep this tag in sync with the @cloudflare/sandbox version in apps/cloud/package.json.
FROM docker.io/cloudflare/sandbox:1.0.3 AS shim

FROM debian:bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 nodejs ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=shim /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
RUN mkdir -p /workspace
WORKDIR /workspace
# No secrets or credentials are baked in or passed at runtime (AGENTS.md §3).
CMD ["sleep", "infinity"]
