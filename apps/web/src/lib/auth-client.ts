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

/** Plain-language copy for the errors these pages can hit. */
export function describeAuthError(error: AuthError | null | undefined): string {
  if (!error) return "Something went wrong. Try again.";
  switch (error.code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return "That email and password don’t match. Try again, or email yourself a code.";
    case "INVALID_EMAIL":
      return "Enter a valid email address.";
    case "USER_ALREADY_EXISTS":
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return "An account with this email already exists. Sign in instead.";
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
  if (error.status >= 500 || error.status === 0) return "We couldn’t reach oryxa. Check your connection and try again.";
  return error.message ?? "Something went wrong. Try again.";
}
