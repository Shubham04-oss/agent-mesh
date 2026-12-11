/**
 * Per-email limits for emailed codes, enforced by one AuthLimiterDO per email (keyed by a hash
 * of the normalized email), so they hold globally rather than per Cloudflare location.
 *
 * - Sends: at most 5 codes per 15 minutes and 20 per day.
 * - Failed verifications: the first 5 in a day are free; after that each attempt waits an
 *   exponential backoff (1 min, 2 min, 4 min, ... capped at 24 h), and 20 failures lock the email
 *   for the rest of that day. Only a successful verification resets failures; sending a new
 *   code does not.
 */
export const SEND_WINDOW_MS = 15 * 60_000;
export const SENDS_PER_WINDOW = 5;
export const SENDS_PER_DAY = 20;
export const FREE_FAILURES = 5;
export const FAILURES_PER_DAY = 20;
export const BASE_BACKOFF_MS = 60_000;
export const DAY_MS = 24 * 60 * 60_000;

export interface LimitState {
  sends: number[];
  failures: number[];
  lockedUntil: number;
}

export interface LimitDecision {
  allowed: boolean;
  retryAfterMs: number;
}

export const emptyLimitState = (): LimitState => ({ sends: [], failures: [], lockedUntil: 0 });

const withinDay = (times: number[], now: number) => times.filter((t) => now - t < DAY_MS);

export function decideSend(state: LimitState, now: number): LimitDecision & { state: LimitState } {
  const sends = withinDay(state.sends, now);
  const recent = sends.filter((t) => now - t < SEND_WINDOW_MS);
  let retryAfterMs = 0;
  if (recent.length >= SENDS_PER_WINDOW) retryAfterMs = recent[0]! + SEND_WINDOW_MS - now;
  if (sends.length >= SENDS_PER_DAY) retryAfterMs = Math.max(retryAfterMs, sends[0]! + DAY_MS - now);
  if (retryAfterMs > 0) return { allowed: false, retryAfterMs, state: { ...state, sends } };
  return { allowed: true, retryAfterMs: 0, state: { ...state, sends: [...sends, now] } };
}

export function decideVerify(state: LimitState, now: number): LimitDecision {
  const retryAfterMs = Math.max(0, state.lockedUntil - now);
  return { allowed: retryAfterMs === 0, retryAfterMs };
}

export function recordVerify(state: LimitState, ok: boolean, now: number): LimitState {
  if (ok) return { ...state, failures: [], lockedUntil: 0 };
  const failures = [...withinDay(state.failures, now), now];
  let lockedUntil = state.lockedUntil;
  if (failures.length >= FAILURES_PER_DAY) {
    lockedUntil = failures[0]! + DAY_MS;
  } else if (failures.length >= FREE_FAILURES) {
    const backoff = Math.min(BASE_BACKOFF_MS * 2 ** (failures.length - FREE_FAILURES), DAY_MS);
    lockedUntil = now + backoff;
  }
  return { ...state, failures, lockedUntil };
}

/** Durable Object name for an email: SHA-256 of the normalized address (no raw email in ids). */
export async function emailLimiterKey(email: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(email.trim().toLowerCase()),
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Rate-limit key for a client IP; IPv6 addresses are grouped by their /64 prefix. */
export function ipRateLimitKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [head = "", tail = ""] = ip.split("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = ip.includes("::") && tail ? tail.split(":") : [];
  const missing = 8 - headParts.length - tailParts.length;
  const parts = ip.includes("::")
    ? [...headParts, ...Array(Math.max(missing, 0)).fill("0"), ...tailParts]
    : headParts;
  return `${parts
    .slice(0, 4)
    .map((p) => (parseInt(p || "0", 16) || 0).toString(16))
    .join(":")}::/64`;
}
