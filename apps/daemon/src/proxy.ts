import crypto from "node:crypto";
import { Hono, type Context } from "hono";

export interface HostUpstreamCredentials {
  anthropicApiKey?: string;
  anthropicOAuthToken?: string;
  openaiApiKey?: string;
  geminiApiKey?: string;
  /** Cloud Worker https origin (from cloudRelayUrl) and this daemon's device token, for Composio MCP. */
  cloudBaseUrl?: string;
  daemonDeviceToken?: string;
}

// MCP Streamable HTTP headers; everything else (incl. the sbx token) stays on the host.
const MCP_FORWARD_HEADERS = ["content-type", "accept", "mcp-session-id", "mcp-protocol-version", "last-event-id"];

export const DEFAULT_UPSTREAM_ORIGINS = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com",
  gemini: "https://generativelanguage.googleapis.com",
};

/**
 * Host-side BYOS LLM Reverse Proxy.
 * Inside the per-agent microVM, BYOS CLIs (`claude`, `codex`, `gemini`) receive ONLY
 * an opaque `sbx_*` session token and point `*_BASE_URL` here (over localhost/vsock).
 * This host proxy validates the session token, swaps in real host credentials,
 * enforces egress domain allowlisting, and meters usage—so raw secrets never enter the VM.
 */
export class ByosCredentialProxy {
  private readonly activeSessions = new Map<string, { agentId: string; createdAt: number }>();

  issueSessionToken(agentId: string): string {
    const token = `sbx_${crypto.randomBytes(24).toString("hex")}`;
    this.activeSessions.set(token, { agentId, createdAt: Date.now() });
    return token;
  }

  revokeSessionToken(token: string): void {
    this.activeSessions.delete(token);
  }

  createApp(
    getCredentials: () => HostUpstreamCredentials,
    upstreams: Record<keyof typeof DEFAULT_UPSTREAM_ORIGINS, string> = DEFAULT_UPSTREAM_ORIGINS,
  ): Hono {
    const app = new Hono();

    app.get("/health", (c) =>
      c.json({ ok: true, activeSessions: this.activeSessions.size }),
    );

    const sessionFor = (c: Context) => {
      const authHeader =
        c.req.header("authorization") ?? c.req.header("x-api-key") ?? "";
      const token = authHeader.replace(/^Bearer\s+/i, "").trim();
      return this.activeSessions.get(token);
    };

    const pipe = async (c: Context, targetUrl: string, headers: Headers) => {
      const response = await fetch(targetUrl, {
        method: c.req.method,
        headers,
        body:
          c.req.method === "GET" || c.req.method === "HEAD"
            ? undefined
            : c.req.raw.body,
        // Node's undici fetch requires half-duplex for ReadableStream bodies.
        duplex: "half",
      } as RequestInit);

      // fetch already decompressed the body, so the upstream encoding/length no longer apply.
      const responseHeaders = new Headers(response.headers);
      responseHeaders.delete("content-encoding");
      responseHeaders.delete("content-length");

      return new Response(response.body, {
        status: response.status,
        headers: responseHeaders,
      });
    };

    const forward = async (
      c: Context,
      upstreamOrigin: string,
      prefix: string,
      injectAuth: (headers: Headers, creds: HostUpstreamCredentials) => void,
    ) => {
      if (!sessionFor(c)) {
        return c.json({ error: "Invalid sandbox session token" }, 401);
      }

      const incomingUrl = new URL(c.req.url);
      const upstreamPath = incomingUrl.pathname.replace(
        new RegExp(`^${prefix}`),
        "",
      );
      const targetUrl = `${upstreamOrigin}${upstreamPath}${incomingUrl.search}`;

      const headers = new Headers(c.req.raw.headers);
      headers.delete("host");
      headers.delete("authorization");
      headers.delete("x-api-key");
      injectAuth(headers, getCredentials());

      return pipe(c, targetUrl, headers);
    };

    // Composio MCP: the cloud Worker holds the Composio project key; the VM only ever sees its sbx token.
    app.all("/composio/mcp", async (c) => {
      const session = sessionFor(c);
      if (!session) {
        return c.json({ error: "Invalid sandbox session token" }, 401);
      }
      const { cloudBaseUrl, daemonDeviceToken } = getCredentials();
      if (!cloudBaseUrl || !daemonDeviceToken) {
        return c.json({ error: "Cloud relay not configured" }, 503);
      }

      const headers = new Headers({ authorization: `Bearer ${daemonDeviceToken}` });
      for (const name of MCP_FORWARD_HEADERS) {
        const value = c.req.header(name);
        if (value) headers.set(name, value);
      }
      return pipe(
        c,
        `${cloudBaseUrl}/mcp/composio/${encodeURIComponent(session.agentId)}`,
        headers,
      );
    });

    app.all("/anthropic/*", (c) =>
      forward(c, upstreams.anthropic, "/anthropic", (headers, creds) => {
        if (creds.anthropicOAuthToken) {
          headers.set("authorization", `Bearer ${creds.anthropicOAuthToken}`);
        } else if (creds.anthropicApiKey) {
          headers.set("x-api-key", creds.anthropicApiKey);
        }
      }),
    );

    app.all("/openai/*", (c) =>
      forward(c, upstreams.openai, "/openai", (headers, creds) => {
        if (creds.openaiApiKey) {
          headers.set("authorization", `Bearer ${creds.openaiApiKey}`);
        }
      }),
    );

    app.all("/gemini/*", (c) =>
      forward(
        c,
        upstreams.gemini,
        "/gemini",
        (headers, creds) => {
          if (creds.geminiApiKey) {
            headers.set("x-goog-api-key", creds.geminiApiKey);
          }
        },
      ),
    );

    return app;
  }
}
