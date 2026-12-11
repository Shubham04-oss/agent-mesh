import { useEffect, useState, type CSSProperties } from "react";
import { toast } from "sonner";
import { Button, GoogleMark } from "../ui";
import { authCall, authClient, describeAuthError } from "../../lib/auth-client";
import { clearGooglePending, lastSignInMethod, markGooglePending } from "../../lib/last-sign-in";

const TOAST_ID = "google-sign-in";

/**
 * Starts Google sign-in. Better Auth answers with Google's URL and the client
 * redirects; Google returns to the cloud worker, which lands back on `/` (`/welcome` for a
 * new account), or on `/sign-in?error=…` when Google sign-in didn't finish (that error shows
 * here as a toast). "Last used" is recorded only once the session exists
 * (lib/last-sign-in.ts › useSettleGoogleSignIn), never on the click.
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

  async function onClick() {
    setPending(true);
    const origin = window.location.origin;
    markGooglePending();
    const { error } = await authCall(() =>
      authClient.signIn.social({
        provider: "google",
        callbackURL: `${origin}/`,
        // A first Google sign-in creates the account: set up the agent first.
        newUserCallbackURL: `${origin}/welcome`,
        errorCallbackURL: `${origin}/sign-in`,
      }),
    );
    if (error) {
      setPending(false);
      clearGooglePending();
      toast.error(describeAuthError(error), {
        id: TOAST_ID,
        description: "Use your email instead for now.",
        duration: Number.POSITIVE_INFINITY,
      });
      return;
    }
    // The browser is navigating to Google; keep the busy state.
  }

  return (
    <Button variant="ghost" icon={<GoogleMark />} loading={pending} onClick={onClick} className={className ?? "w-full"} style={style}>
      {label}
      {lastUsed ? <span className="absolute right-[18px] text-[12px] font-normal text-ink-muted">Last used</span> : null}
    </Button>
  );
}

/**
 * Copy for the `error` Better Auth puts on errorCallbackURL. The param is
 * never echoed, and no message says whether an account exists.
 */
export function describeGoogleError(code: string): string {
  switch (code) {
    case "access_denied":
      return "Google sign-in was cancelled.";
    case "email_not_found":
      return "Google didn’t share an email address with us.";
    default:
      return "Google sign-in didn’t finish.";
  }
}
