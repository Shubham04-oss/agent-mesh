import { useEffect, useState, type CSSProperties } from "react";
import { toast } from "sonner";
import { Button, GoogleMark } from "../ui";
import { authClient, describeAuthError } from "../../lib/auth-client";
import { lastSignInMethod, rememberSignInMethod } from "../../lib/last-sign-in";

/**
 * Starts Google sign-in. Better Auth answers with Google's URL and the client
 * redirects; Google returns to the cloud worker, which lands back on `/`
 * (or `/welcome` for a new account).
 * When Google isn't configured on the server, a toast says so and stays
 * until dismissed. Shows "Last used" when Google was this browser's last way in.
 */
export function GoogleButton({ label, style, className }: { label: string; style?: CSSProperties; className?: string }) {
  const [pending, setPending] = useState(false);
  const [lastUsed, setLastUsed] = useState(false);
  useEffect(() => setLastUsed(lastSignInMethod() === "google"), []);

  async function onClick() {
    setPending(true);
    const origin = window.location.origin;
    const { error } = await authClient.signIn.social({
      provider: "google",
      callbackURL: `${origin}/`,
      // A first Google sign-in creates the account: set up the agent first.
      newUserCallbackURL: `${origin}/welcome`,
      errorCallbackURL: `${origin}/sign-in`,
    });
    if (error) {
      setPending(false);
      toast.error(describeAuthError(error), {
        id: "google-sign-in",
        description: "Use your email instead for now.",
        duration: Number.POSITIVE_INFINITY,
      });
      return;
    }
    rememberSignInMethod("google");
    // The browser is navigating to Google; keep the busy state.
  }

  return (
    <Button variant="ghost" icon={<GoogleMark />} loading={pending} onClick={onClick} className={className ?? "w-full"} style={style}>
      {label}
      {lastUsed ? <span className="absolute right-[18px] text-[12px] font-normal text-ink-muted">Last used</span> : null}
    </Button>
  );
}
