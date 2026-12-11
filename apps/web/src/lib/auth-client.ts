import { createAuthClient } from "better-auth/react";
import { emailOTPClient } from "better-auth/client/plugins";

/**
 * Better Auth client for the web app.
 *
 * No baseURL: in the browser Better Auth uses `window.location.origin`, and
 * `/api/auth/*` reaches the cloud worker through the same-origin proxy
 * (vite.config.ts in dev), the way the rest of the app calls `/api/*`.
 */
export const authClient = createAuthClient({
  plugins: [emailOTPClient()],
});

export const { useSession } = authClient;

/** Better Auth error shape returned by every client call. */
export interface AuthError {
  code?: string;
  message?: string;
  status: number;
  statusText?: string;
}

/** The error a call reports when the network (not the server) failed. */
export const NETWORK_ERROR: AuthError = { status: 0, code: "NETWORK_ERROR" };

/**
 * Runs a Better Auth client call and never throws: better-fetch throws on a
 * network failure (offline, DNS, CORS), which would leave a busy button
 * spinning forever. That case comes back as `NETWORK_ERROR` instead.
 */
export async function authCall<R>(call: () => Promise<R>): Promise<R | { data: null; error: AuthError }> {
  try {
    return await call();
  } catch {
    return { data: null, error: NETWORK_ERROR };
  }
}

/**
 * Plain-language copy for the errors these pages can hit. Sign-up never says
 * whether an email already has an account: the server answers the same either
 * way and the next step is always "check your email".
 */
export function describeAuthError(error: AuthError | null | undefined): string {
  if (!error) return "Something went wrong. Try again.";
  switch (error.code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return "That email and password don’t match.";
    case "INVALID_EMAIL":
      return "Enter a valid email address.";
    case "PASSWORD_TOO_SHORT":
      return "Use at least 8 characters.";
    case "PASSWORD_TOO_LONG":
      return "Use at most 128 characters.";
    case "INVALID_OTP":
      return "That code didn’t work. Check the email and try again.";
    case "OTP_EXPIRED":
      return "That code has expired. Send a new one.";
    case "TOO_MANY_ATTEMPTS":
      return "Too many tries. Send a new code.";
    case "PROVIDER_NOT_FOUND":
      return "Google sign-in isn’t set up on this server yet.";
  }
  if (error.status === 429) return "Too many tries. Wait a minute, then try again.";
  if (error.status === 503) return "Email sign-in isn’t set up on this server yet.";
  if (error.status === 0) return "We couldn’t reach oryxa. Check your connection, then try again.";
  if (error.status >= 500) return "Something went wrong on our side. Try again in a moment.";
  return error.message ?? "Something went wrong. Try again.";
}
