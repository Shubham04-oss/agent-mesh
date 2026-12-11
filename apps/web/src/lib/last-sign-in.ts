import { useEffect } from "react";
import { useSession } from "./auth-client";

/** Remembers this browser's last way in, for the "Last used" hint. */
const KEY = "oryxa:last-sign-in";
/** Set when the browser leaves for Google; settled when it comes back. */
const PENDING_KEY = "oryxa:google-pending";
export type SignInMethod = "google" | "email" | "code";

export function rememberSignInMethod(method: SignInMethod) {
  try {
    localStorage.setItem(KEY, method);
  } catch {
    // storage unavailable (private mode): the hint is optional
  }
}

export function lastSignInMethod(): SignInMethod | null {
  try {
    return localStorage.getItem(KEY) as SignInMethod | null;
  } catch {
    return null;
  }
}

/** The browser is about to leave for Google. Nothing is recorded yet. */
export function markGooglePending() {
  try {
    sessionStorage.setItem(PENDING_KEY, "1");
  } catch {
    // the hint is optional
  }
}

/** Google came back with an error: forget the pending sign-in. */
export function clearGooglePending() {
  try {
    sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // the hint is optional
  }
}

/**
 * Mounted once at the root: when the browser returns from Google with a
 * session, Google becomes "Last used". A cancelled or failed Google sign-in
 * never records it.
 */
export function useSettleGoogleSignIn() {
  const { data, isPending } = useSession();
  const signedIn = Boolean(data?.session);
  useEffect(() => {
    if (isPending) return;
    let pending = false;
    try {
      pending = sessionStorage.getItem(PENDING_KEY) === "1";
    } catch {
      return;
    }
    if (!pending || !signedIn) return;
    clearGooglePending();
    rememberSignInMethod("google");
  }, [isPending, signedIn]);
}
