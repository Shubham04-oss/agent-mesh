import { useEffect, useRef, useState, type FormEvent } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AuthHeading, AuthLink, Steps, delay } from "../../components/auth/auth-shell";
import { formatSeconds, useCountdown } from "../../components/auth/code-step";
import { linkClass } from "../../components/auth/link";
import { Button, Field, Input } from "../../components/ui";
import { auth, describeAuthError } from "../../lib/auth-client";
import { takeHandedOffEmail } from "../../lib/email-handoff";
import { isEmail, useRedirectIfSignedIn } from "../../lib/use-redirect-if-signed-in";

export const Route = createFileRoute("/_auth/forgot-password")({
  head: () => ({ meta: [{ title: "Reset your password · oryxa" }] }),
  component: ForgotPasswordPage,
});

type Step = "email" | "sent";

/**
 * Asks for a password-reset link. The answer is the same whether or not the
 * email has an account ("If an account exists…"), so the page never says
 * which emails are registered. A 429 holds the button for Retry-After.
 */
function ForgotPasswordPage() {
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  useRedirectIfSignedIn();
  useEffect(() => {
    const handedOff = takeHandedOffEmail();
    if (handedOff) setEmail(handedOff);
  }, []);

  return (
    <Steps order={["email", "sent"] as const} active={step}>
      {(key) =>
        key === "email" ? (
          <EmailStep email={email} onEmailChange={setEmail} onSent={() => setStep("sent")} />
        ) : (
          <>
            <AuthHeading
              enter={false}
              title="Check your email"
              sub={
                <>
                  If an account exists for <b className="font-medium break-all text-ink">{email.trim()}</b>, we sent it a link
                  to reset your password.
                </>
              }
            />
            <div className="flex items-center justify-between gap-3 text-[13.5px] text-ink-secondary">
              <button type="button" onClick={() => setStep("email")} className={linkClass}>
                Use a different email
              </button>
              <AuthLink to="/sign-in" className={linkClass}>
                Back to sign in
              </AuthLink>
            </div>
          </>
        )
      }
    </Steps>
  );
}

function EmailStep({ email, onEmailChange, onSent }: { email: string; onEmailChange: (email: string) => void; onSent: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const wait = useCountdown(0, 0);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || wait.seconds > 0) return;
    setAttempt((n) => n + 1);
    if (!isEmail(email)) {
      setError(email ? "Enter a valid email address." : "Enter your email.");
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    const { error: sendError } = await auth.forgotPassword(email.trim());
    setBusy(false);
    if (sendError) {
      setError(describeAuthError(sendError));
      if (sendError.status === 429) wait.restart(sendError.retryAfter);
      inputRef.current?.focus();
      return;
    }
    setError(null);
    onSent();
  }

  return (
    <>
      <AuthHeading title="Reset your password" sub="Enter your email and we’ll send you a link to choose a new one." />
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-(--auth-gap)">
        <Field label="Email" error={error} errorKey={attempt} className="enter-rise" style={delay(100)}>
          <Input
            ref={inputRef}
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            spellCheck={false}
            placeholder="you@company.com"
            value={email}
            onChange={(e) => {
              onEmailChange(e.target.value);
              if (error) setError(null);
            }}
          />
        </Field>
        <Button type="submit" arrow loading={busy} disabled={wait.seconds > 0} loadingLabel="Sending link" className="enter-rise mt-1 w-full" style={delay(140)}>
          {wait.seconds > 0 ? <span className="tabular-nums">Send again in {formatSeconds(wait.seconds)}</span> : "Send reset link"}
        </Button>
      </form>
      <p className="enter-fade mt-1 text-center text-[13.5px]" style={delay(200)}>
        <AuthLink to="/sign-in" className={linkClass}>
          Back to sign in
        </AuthLink>
      </p>
    </>
  );
}
