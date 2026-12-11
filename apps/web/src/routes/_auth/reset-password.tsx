import { useEffect, useRef, useState, type FormEvent } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AuthHeading, AuthLink, delay } from "../../components/auth/auth-shell";
import { linkClass } from "../../components/auth/link";
import { PasswordMeter, scorePassword, strengthHelp } from "../../components/auth/password-strength";
import { Button, Field, PasswordInput } from "../../components/ui";
import { enterAfterSignIn } from "../../lib/after-sign-in";
import { auth, describeAuthError } from "../../lib/auth-client";
import { rememberSignInMethod } from "../../lib/last-sign-in";

export const Route = createFileRoute("/_auth/reset-password")({
  validateSearch: (search: Record<string, unknown>): { token?: string } =>
    typeof search.token === "string" && search.token ? { token: search.token } : {},
  head: () => ({ meta: [{ title: "Choose a new password · oryxa" }] }),
  component: ResetPasswordPage,
});

const MIN_PASSWORD = 8;

/**
 * The page a reset link opens (`?token=`). The token is read once into
 * memory and dropped from the address bar, so it doesn't linger in history
 * or leak through a Referer. A good reset signs the user in.
 */
function ResetPasswordPage() {
  const navigate = useNavigate();
  const search = Route.useSearch();
  const [token] = useState(() => search.token ?? null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [linkDead, setLinkDead] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!search.token) return;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    // once, on arrival
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!token || linkDead) {
    return (
      <div className="flex flex-col gap-(--auth-gap)">
        <AuthHeading
          title={token ? "This link has expired" : "This link is incomplete"}
          sub={token ? "Reset links work once and for a short time. Ask for a new one." : "Open the link from the email again, or ask for a new one."}
        />
        <AuthLink to="/forgot-password" className={`enter-rise ${linkClass}`}>
          Send a new reset link
        </AuthLink>
      </div>
    );
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || !token) return;
    setAttempt((n) => n + 1);
    if (password.length < MIN_PASSWORD) {
      setError("Use at least 8 characters.");
      passwordRef.current?.focus();
      return;
    }
    setBusy(true);
    const { data, error: resetError } = await auth.resetPassword({ token, password });
    if (resetError) {
      setBusy(false);
      if (resetError.code === "invalid_code" || resetError.code === "code_expired") {
        setLinkDead(true);
        return;
      }
      setError(describeAuthError(resetError));
      passwordRef.current?.focus();
      return;
    }
    rememberSignInMethod("email");
    await enterAfterSignIn(data, navigate);
  }

  return (
    <div className="flex flex-col gap-(--auth-gap)">
      <AuthHeading title="Choose a new password" sub="You’ll be signed in once it’s saved." />
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-(--auth-gap)">
        <Field label="New password" error={error} errorKey={attempt} help={strengthHelp(password)} className="enter-rise" style={delay(120)}>
          <div className="flex flex-col gap-2">
            <PasswordInput
              ref={passwordRef}
              name="new-password"
              autoComplete="new-password"
              placeholder="At least 8 characters"
              minLength={MIN_PASSWORD}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
            />
            <PasswordMeter strength={scorePassword(password)} />
          </div>
        </Field>
        <Button type="submit" arrow loading={busy} loadingLabel="Saving your password" className="enter-rise mt-1 w-full" style={delay(160)}>
          Save and sign in
        </Button>
      </form>
    </div>
  );
}
