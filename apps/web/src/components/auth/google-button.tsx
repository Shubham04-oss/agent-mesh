import { useEffect, useState, type CSSProperties } from "react";
import { toast } from "sonner";
import { Button, GoogleMark } from "../ui";
import { googleSignInUrl } from "../../lib/auth-client";
import { clearGooglePending, lastSignInMethod, markGooglePending } from "../../lib/last-sign-in";

const TOAST_ID = "google-sign-in";

/**
 * Starts Google sign-in: a full-page navigation to /api/auth/google. The
 * worker returns the browser to `/`, or to `/sign-in?error=google_failed`
 * when Google sign-in didn't finish (shown here as a toast). "Last used" is
 * recorded only once the session exists (lib/last-sign-in.ts ›
 * useSettleGoogleSignIn), never on the click; a bfcache restore (Back from
 * Google) frees the busy button.
 */
export function GoogleButton({ label, style, className }: { label: string; style?: CSSProperties; className?: string }) {
  const [pending, setPending] = useState(false);
  const [lastUsed, setLastUsed] = useState(false);
  useEffect(() => setLastUsed(lastSignInMethod() === "google"), []);

  // Back from Google's page restores this page from the bfcache with the
  // button still busy: reset it.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setPending(false);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  // Google sign-in came back with ?error=: say so, then drop it from the URL.
  useEffect(() => {
    const url = new URL(window.location.href);
    const code = url.searchParams.get("error");
    if (!code) return;
    clearGooglePending();
    url.searchParams.delete("error");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    toast.error(describeGoogleError(code), {
      id: TOAST_ID,
      description: "Try again, or use your email instead.",
      duration: Number.POSITIVE_INFINITY,
    });
  }, []);

  function onClick() {
    setPending(true);
    markGooglePending();
    // A full-page redirect flow: the worker sends the browser to Google and
    // back to `return` (a new account then goes on to /welcome), or to
    // /sign-in?error=google_failed.
    window.location.assign(googleSignInUrl("/"));
  }

  return (
    <Button variant="ghost" icon={<GoogleMark />} loading={pending} onClick={onClick} className={className ?? "w-full"} style={style}>
      {label}
      {lastUsed ? <span className="absolute right-[18px] text-[12px] font-normal text-ink-muted">Last used</span> : null}
    </Button>
  );
}

/**
 * Copy for the `error` the worker puts on /sign-in after Google. The param is
 * never echoed, and no message says whether an account exists.
 */
export function describeGoogleError(code: string): string {
  switch (code) {
    case "access_denied":
      return "Google sign-in was cancelled.";
    case "not_configured":
      return "Google sign-in isn’t set up on this server yet.";
    default:
      return "Google sign-in didn’t finish.";
  }
}
