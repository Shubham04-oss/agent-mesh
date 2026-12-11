import { useSyncExternalStore } from "react";

/**
 * The web app's auth client: plain `fetch` calls to the cloud worker's
 * `/api/auth/*` endpoints (WorkOS behind them, our own pages in front).
 * Same origin: `/api/*` reaches the worker through the dev proxy
 * (vite.config.ts) or the deployed route, and the session is an httpOnly
 * cookie, so every call sends `credentials: "include"`.
 *
 * Every call resolves to `{ data, error }` and never throws: a network
 * failure (offline, DNS, CORS) comes back as NETWORK_ERROR, so a busy
 * button can always reset.
 */

export interface AuthUser {
  id: string;
  email: string;
  name: string | null;
}

/** POST /sign-in/password, /verify, /code/verify, /password/reset. Sets the session cookie. */
export interface SignedIn {
  status: "signed_in";
  user: AuthUser;
  onboarded: boolean;
}

/** A code was emailed; the next step is "Check your email". */
export interface VerifyEmail {
  status: "verify_email";
  email: string;
}

export interface AuthSession {
  user: AuthUser;
  organizationId: string | null;
}

/** The server's error codes (`{ error: { code, message, field? } }`). */
export type AuthErrorCode =
  | "invalid_credentials"
  | "invalid_code"
  | "code_expired"
  | "rate_limited"
  | "weak_password"
  | "invalid_email"
  | "not_configured"
  | "server_error"
  | "google_failed"
  | "network_error"
  | (string & {});

export interface AuthError {
  code?: AuthErrorCode;
  message?: string;
  /** The form field the error belongs to, when the server names one. */
  field?: string;
  /** HTTP status; 0 for a network failure. */
  status: number;
  /** Seconds to wait, from Retry-After, on a 429. */
  retryAfter?: number;
}

export type AuthResult<T> = { data: T; error: null } | { data: null; error: AuthError };

/** The error a call reports when the network (not the server) failed. */
export const NETWORK_ERROR: AuthError = { status: 0, code: "network_error" };

/**
 * Runs an auth request and never throws (see the file comment). Kept as its
 * own helper so any call, including ones outside this module, can use it.
 */
export async function authCall<T>(call: () => Promise<AuthResult<T>>): Promise<AuthResult<T>> {
  try {
    return await call();
  } catch {
    return { data: null, error: NETWORK_ERROR };
  }
}

async function request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<AuthResult<T>> {
  return authCall(async () => {
    const res = await fetch(`/api/auth${path}`, {
      method,
      credentials: "include",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as { error?: Partial<AuthError> } | null;
    if (res.ok) return { data: json as T, error: null };
    const error: AuthError = { status: res.status, ...json?.error };
    if (res.status === 429) {
      const seconds = Number(res.headers.get("retry-after"));
      error.retryAfter = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 60;
      error.code ??= "rate_limited";
    }
    if (res.status === 503) error.code ??= "not_configured";
    return { data: null, error };
  });
}

/** The agreed endpoints. */
export const auth = {
  /** Always answers verify_email (new and existing emails alike). */
  signUp: (input: { email: string; password: string; name?: string }) => request<VerifyEmail>("POST", "/sign-up", input),
  /** The sign-up / unverified-sign-in code. */
  verify: (input: { email: string; code: string }) => request<SignedIn>("POST", "/verify", input),
  /** Sends a fresh verification code for a pending sign-up. */
  resendVerification: (email: string) => request<VerifyEmail>("POST", "/verify/resend", { email }),
  signInWithPassword: (input: { email: string; password: string }) => request<SignedIn | VerifyEmail>("POST", "/sign-in/password", input),
  /** Sign in with a code. An email without an account gets one: the code proves ownership. */
  sendCode: (email: string) => request<{ status: "code_sent" }>("POST", "/code/send", { email }),
  verifyCode: (input: { email: string; code: string }) => request<SignedIn>("POST", "/code/verify", input),
  forgotPassword: (email: string) => request<{ status: "sent" }>("POST", "/password/forgot", { email }),
  resetPassword: (input: { token: string; password: string }) => request<SignedIn>("POST", "/password/reset", input),
  /** Switches the session's active organization (the caller must be a member). */
  setActiveOrganization: async (organizationId: string) => {
    const result = await request<{ status: "ok"; organizationId: string }>("POST", "/organization/set-active", { organizationId });
    if (!result.error) await refreshSession();
    return result;
  },
  signOut: async () => {
    const result = await request<{ status: "signed_out" }>("POST", "/sign-out");
    if (!result.error) setSession(null);
    return result;
  },
};

/**
 * Development only (the worker's ENVIRONMENT is exactly "development"): sign
 * in as any email without WorkOS. 404 everywhere else.
 */
export async function devSignIn(input: { email: string; name?: string }): Promise<AuthResult<SignedIn>> {
  const result = await authCall<SignedIn>(async () => {
    const res = await fetch("/api/dev/sign-in", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    const json = (await res.json().catch(() => null)) as { error?: Partial<AuthError> } | null;
    return res.ok ? { data: json as SignedIn, error: null } : { data: null, error: { status: res.status, ...json?.error } };
  });
  if (!result.error) await refreshSession();
  return result;
}

/** Google is a full-page redirect flow; it comes back to `returnPath`, or to /sign-in?error=google_failed. */
export function googleSignInUrl(returnPath = "/"): string {
  return `/api/auth/google?return=${encodeURIComponent(returnPath)}`;
}

// ── Session ─────────────────────────────────────────────────────────
// A tiny store over GET /api/auth/session, read once per page load and
// refreshed after anything that signs in or out.
interface SessionState {
  data: AuthSession | null;
  isPending: boolean;
}
const PENDING: SessionState = { data: null, isPending: true };
let sessionState: SessionState = PENDING;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function setSession(data: AuthSession | null) {
  sessionState = { data, isPending: false };
  for (const listener of listeners) listener();
}

/** Re-reads the session (after signed_in, or to check one). */
export function refreshSession(): Promise<void> {
  loading = (async () => {
    const { data } = await request<AuthSession>("GET", "/session");
    setSession(data);
  })();
  return loading;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!loading) void refreshSession();
  return () => listeners.delete(listener);
}

/** `{ data, isPending }`: data is the session, or null when signed out. */
export function useSession(): SessionState {
  return useSyncExternalStore(subscribe, () => sessionState, () => PENDING);
}

// ── Copy ────────────────────────────────────────────────────────────
/**
 * Plain-language copy for the errors these pages can hit. Sign-up never says
 * whether an email already has an account: the server answers the same either
 * way and the next step is always "check your email".
 */
export function describeAuthError(error: AuthError | null | undefined): string {
  if (!error) return "Something went wrong. Try again.";
  switch (error.code) {
    case "invalid_credentials":
      return "Email or password is incorrect.";
    case "invalid_code":
      return "That code didn’t work. Check the email and try again.";
    case "code_expired":
      return "That code has expired. Send a new one.";
    case "invalid_email":
      return "Enter a valid email address.";
    case "weak_password":
      return error.message ?? "Choose a stronger password.";
    case "google_failed":
      return "Google sign-in didn’t finish.";
    case "network_error":
      return "We couldn’t reach oryxa. Check your connection, then try again.";
    case "not_configured":
      return "Sign-in isn’t set up on this server yet.";
    case "server_error":
      return "Something went wrong on our side. Try again in a moment.";
  }
  if (error.status === 429) return error.retryAfter ? `Too many tries. Try again in ${formatWait(error.retryAfter)}.` : "Too many tries. Wait a minute, then try again.";
  if (error.status === 503) return "Sign-in isn’t set up on this server yet.";
  if (error.status === 0) return "We couldn’t reach oryxa. Check your connection, then try again.";
  if (error.status >= 500) return "Something went wrong on our side. Try again in a moment.";
  return "Something went wrong. Try again.";
}

/** "45 seconds", "2 minutes": a wait in words. */
export function formatWait(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}
