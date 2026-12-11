import type { Env } from "../env.js";

const MAX_PATH_LENGTH = 128;
const MAX_WRITE_BYTES = 64 * 1024;
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

/**
 * Validates and normalizes a relative path inside an agent's R2 `/home/agent` prefix.
 * Rejects path traversal, leading slashes, empty segments, and unsafe characters.
 */
export function normalizeAgentHomePath(relativePath: string): string {
  const trimmed = relativePath.trim().replace(/^\/+/, "");
  if (!trimmed || trimmed.length > MAX_PATH_LENGTH) {
    throw new Error("Invalid home file path");
  }
  const segments = trimmed.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || !SAFE_SEGMENT.test(seg)) {
      throw new Error(`Unsafe home file path: ${relativePath}`);
    }
  }
  return segments.join("/");
}

export function isPrivateMemoryPath(normalizedPath: string): boolean {
  const lower = normalizedPath.toLowerCase();
  return lower === "memory.md" || lower.startsWith("memory/");
}

export function agentHomePrefix(agentId: string): string {
  return `agents/${agentId}/home/`;
}

export function r2KeyForAgentFile(agentId: string, relativePath: string): string {
  return `${agentHomePrefix(agentId)}${normalizeAgentHomePath(relativePath)}`;
}

/**
 * The AGENT.md seeded into a new agent's home. It holds only working rules:
 * the agent's name and its approval policy come from its profile (Postgres)
 * and are written into the system instructions, so a rename or a policy
 * change never contradicts this file.
 */
export const DEFAULT_AGENT_MARKDOWN = [
  "# Agent notes",
  "",
  "Your name and how much you may do without asking come from your profile settings, not from this file.",
  "",
  "## Operating Rules",
  "- Save durable user preferences, active projects, and key decisions into `MEMORY.md` using `writeHomeFileTool`.",
  "- Save structured working notes or drafts under `workspace/`.",
  "- Ask teammate agents via `dispatchToAgentTool` when they own the context you need.",
].join("\n");

/**
 * The AGENT.md seeded before profiles existed. It hard-coded the agent's
 * name and "always ask before irreversible actions", which contradict a
 * renamed agent and the approval policy chosen in onboarding.
 */
export function legacyDefaultAgentMarkdown(input: { agentId: string; displayName: string; kind: string }): string {
  return [
    `# ${input.displayName}`,
    "",
    "## Identity",
    `You are **${input.displayName}** (\`${input.agentId}\`), a central always-on ${input.kind} agent on Agent Mesh.`,
    "",
    "## Operating Rules",
    "- Save durable user preferences, active projects, and key decisions into `MEMORY.md` using `writeHomeFileTool`.",
    "- Save structured working notes or drafts under `workspace/`.",
    "- Ask teammate agents via `dispatchToAgentTool` when they own the context you need.",
    "- Always call `requestHumanApprovalTool` before irreversible external actions.",
  ].join("\n");
}

/**
 * True when `text` is the legacy default, byte for byte, for this agent under
 * whatever name and kind it was seeded with (it may have been renamed since).
 * A file the user or agent edited never matches, so it is never touched.
 */
export function isLegacyDefaultAgentMarkdown(text: string, agentId: string): boolean {
  const heading = /^# (.+)\n/.exec(text);
  const identity = /^You are \*\*(.+)\*\* \(`[^`\n]+`\), a central always-on (\S+) agent on Agent Mesh\.$/m.exec(text);
  if (!heading || !identity || heading[1] !== identity[1]) return false;
  return text === legacyDefaultAgentMarkdown({ agentId, displayName: heading[1]!, kind: identity[2]! });
}

export async function ensureDefaultAgentHomeInR2(
  env: Pick<Env, "AGENT_STORAGE">,
  input: { agentId: string; displayName: string; kind: string },
): Promise<void> {
  const defaults: Array<[string, string]> = [
    ["AGENT.md", DEFAULT_AGENT_MARKDOWN],
    [
      "MEMORY.md",
      [
        `# ${input.displayName} — Persistent Memory`,
        "",
        "## Preferences & Working Style",
        "- Concise, factual updates.",
        "",
        "## Active Projects & Context",
        "- (Updated automatically as you work together.)",
      ].join("\n"),
    ],
  ];

  for (const [fileName, content] of defaults) {
    const key = r2KeyForAgentFile(input.agentId, fileName);
    try {
      const existing = await env.AGENT_STORAGE.head(key);
      if (!existing) {
        await env.AGENT_STORAGE.put(key, content, {
          httpMetadata: { contentType: "text/markdown; charset=utf-8" },
        });
      } else if (fileName === "AGENT.md") {
        // Repair homes seeded with the old, contradicting default (untouched files only).
        const current = await (await env.AGENT_STORAGE.get(key))?.text();
        if (current !== undefined && isLegacyDefaultAgentMarkdown(current, input.agentId)) {
          await env.AGENT_STORAGE.put(key, content, {
            httpMetadata: { contentType: "text/markdown; charset=utf-8" },
          });
        }
      }
    } catch {
      // R2 seeding is best-effort (mocked storage in unit tests may only implement .get)
    }
  }
}

export async function loadAgentHomeContextFromR2(
  env: Pick<Env, "AGENT_STORAGE">,
  agentId: string,
  memoryBoundary: "none" | "work_only" | "team_shared",
): Promise<string | undefined> {
  const files = ["AGENT.md"];
  if (memoryBoundary !== "none") {
    files.push("MEMORY.md");
  }

  const parts: string[] = [];
  for (const fileName of files) {
    try {
      const obj = await env.AGENT_STORAGE.get(r2KeyForAgentFile(agentId, fileName));
      if (obj) {
        const text = (await obj.text()).trim();
        if (text) {
          parts.push(`### ${fileName}\n${text.slice(0, 6000)}`);
        }
      }
    } catch {
      // Optional R2 file
    }
  }
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

export async function listAgentHomeFiles(
  env: Pick<Env, "AGENT_STORAGE">,
  agentId: string,
  memoryBoundary: "none" | "work_only" | "team_shared",
): Promise<Array<{ path: string; size: number; uploaded?: string }>> {
  const prefix = agentHomePrefix(agentId);
  const listed = await env.AGENT_STORAGE.list({ prefix, limit: 100 });
  const files: Array<{ path: string; size: number; uploaded?: string }> = [];

  for (const obj of listed.objects) {
    const rel = obj.key.slice(prefix.length);
    if (!rel) continue;
    if (memoryBoundary === "none" && isPrivateMemoryPath(rel)) continue;
    files.push({
      path: rel,
      size: obj.size,
      uploaded: obj.uploaded instanceof Date ? obj.uploaded.toISOString() : undefined,
    });
  }
  return files;
}

export async function readAgentHomeFile(
  env: Pick<Env, "AGENT_STORAGE">,
  agentId: string,
  relativePath: string,
  memoryBoundary: "none" | "work_only" | "team_shared",
): Promise<{ found: boolean; path: string; content?: string; error?: string }> {
  const normalized = normalizeAgentHomePath(relativePath);
  if (memoryBoundary === "none" && isPrivateMemoryPath(normalized)) {
    return {
      found: false,
      path: normalized,
      error: "Access denied: memoryBoundary='none' blocks reading private memory.",
    };
  }
  const obj = await env.AGENT_STORAGE.get(r2KeyForAgentFile(agentId, normalized));
  if (!obj) {
    return { found: false, path: normalized };
  }
  const text = await obj.text();
  return { found: true, path: normalized, content: text.slice(0, 24_000) };
}

export async function writeAgentHomeFile(
  env: Pick<Env, "AGENT_STORAGE">,
  agentId: string,
  relativePath: string,
  content: string,
  hopDepth: number,
): Promise<{ ok: boolean; path: string; bytes?: number; error?: string }> {
  if (hopDepth > 0) {
    return {
      ok: false,
      path: relativePath,
      error: "Write denied: incoming peer requests cannot modify this agent's home files.",
    };
  }
  const normalized = normalizeAgentHomePath(relativePath);
  const bytes = new TextEncoder().encode(content).byteLength;
  if (bytes > MAX_WRITE_BYTES) {
    return {
      ok: false,
      path: normalized,
      error: `File exceeds ${MAX_WRITE_BYTES} byte limit.`,
    };
  }
  await env.AGENT_STORAGE.put(r2KeyForAgentFile(agentId, normalized), content, {
    httpMetadata: { contentType: "text/markdown; charset=utf-8" },
  });
  return { ok: true, path: normalized, bytes };
}
