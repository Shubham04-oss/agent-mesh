import { useState } from "react";
import { toast } from "sonner";
import { Button, GoogleMark } from "../ui";
import { authClient, describeAuthError } from "../../lib/auth-client";

/**
 * Starts Google sign-in. Better Auth answers with Google's URL and the client
 * redirects; Google returns to the cloud worker, which lands back on `/`.
 * When Google isn't configured on the server, a toast says so and stays
 * until dismissed.
 */
export function GoogleButton({ label }: { label: string }) {
  const [pending, setPending] = useState(false);

  async function onClick() {
    setPending(true);
    const origin = window.location.origin;
    const { error } = await authClient.signIn.social({
      provider: "google",
      callbackURL: `${origin}/`,
      errorCallbackURL: `${origin}/sign-in`,
    });
    if (error) {
      setPending(false);
      toast.error(describeAuthError(error), {
        id: "google-sign-in",
        description: "Use your email instead for now.",
        duration: Number.POSITIVE_INFINITY,
      });
    }
    // On success the browser is navigating to Google; keep the spinner.
  }

  return (
    <Button variant="ghost" icon={<GoogleMark />} loading={pending} onClick={onClick} className="w-full">
      {label}
    </Button>
  );
}
