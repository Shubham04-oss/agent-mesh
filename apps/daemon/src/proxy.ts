import crypto from "node:crypto";
import { Hono, type Context } from "hono";

export interface HostUpstreamCredentials {
  anthropicApiKey?: string;
  anthropicOAuthToken?: string;
  openaiApiKey?: string;
  geminiApiKey?: string;
}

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

  createApp(getCredentials: () => HostUpstreamCredentials): Hono {
    const app = new Hono();

    app.get("/health", (c) =>
      c.json({ ok: true, activeSessions: this.activeSessions.size }),
    );

    const forward = async (
      c: Context,
      upstreamOrigin: string,
      prefix: string,
      injectAuth: (headers: Headers, creds: HostUpstreamCredentials) => void,
    ) => {
      const authHeader =
        c.req.header("authorization") ?? c.req.header("x-api-key") ?? "";
      const token = authHeader.replace(/^Bearer\s+/i, "").trim();

      if (!this.activeSessions.has(token)) {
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

      const response = await fetch(targetUrl, {
        method: c.req.method,
        headers,
        body:
          c.req.method === "GET" || c.req.method === "HEAD"
            ? undefined
            : c.req.raw.body,
      });

      return new Response(response.body, {
        status: response.status,
        headers: response.headers,
      });
    };

    app.all("/anthropic/*", (c) =>
      forward(c, "https://api.anthropic.com", "/anthropic", (headers, creds) => {
        if (creds.anthropicOAuthToken) {
          headers.set("authorization", `Bearer ${creds.anthropicOAuthToken}`);
        } else if (creds.anthropicApiKey) {
          headers.set("x-api-key", creds.anthropicApiKey);
        }
      }),
    );

    app.all("/openai/*", (c) =>
      forward(c, "https://api.openai.com", "/openai", (headers, creds) => {
        if (creds.openaiApiKey) {
          headers.set("authorization", `Bearer ${creds.openaiApiKey}`);
        }
      }),
    );

    app.all("/gemini/*", (c) =>
      forward(
        c,
        "https://generativelanguage.googleapis.com",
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
