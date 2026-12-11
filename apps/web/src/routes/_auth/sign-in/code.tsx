import { useEffect, useRef, useState, type FormEvent } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  AuthHeading,
  AuthLink,
  Steps,
  delay,
} from "../../../components/auth/auth-shell";
import { linkClass } from "../../../components/auth/link";
import { CodeStep, aDigitCode, formatSeconds, useCountdown } from "../../../components/auth/code-step";
import { Button, Field, Input } from "../../../components/ui";
import { auth, describeAuthError } from "../../../lib/auth-client";
import { enterAfterSignIn } from "../../../lib/after-sign-in";
import { takeHandedOffEmail } from "../../../lib/email-handoff";
import { rememberSignInMethod } from "../../../lib/last-sign-in";
import {
  isEmail,
  useRedirectIfSignedIn,
} from "../../../lib/use-redirect-if-signed-in";

export const Route = createFileRoute("/_auth/sign-in/code")({
  head: () => ({ meta: [{ title: "Sign in with a code · oryxa" }] }),
  component: SignInCodePage,
});

type Step = "email" | "code";

function SignInCodePage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  // An email typed on the password page carries over (never in the URL).
  useEffect(() => {
    const handedOff = takeHandedOffEmail();
    if (handedOff) setEmail(handedOff);
  }, []);
  const [busy, setBusy] = useState(false);
  // Set on every arrival at the code step, so the resend cooldown restarts.
  const [sentAt, setSentAt] = useState(0);
  const otpRef = useRef<HTMLInputElement>(null);
  // While a code is checked, the light-speed warp (not the redirect) takes us home.
  useRedirectIfSignedIn({ enabled: !busy });

  return (
    <Steps
      order={["email", "code"] as const}
      active={step}
      // Entering the code step puts the cursor in the code: that is the
      // next thing to do. The code input is described by the step's sub,
      // so screen readers still hear where the code went.
      focusTarget={(key) => (key === "code" ? otpRef.current : undefined)}
    >
      {(key) =>
        key === "email" ? (
          <EmailStep
            email={email}
            onEmailChange={setEmail}
            busy={busy}
            setBusy={setBusy}
            onSent={() => {
              setSentAt(Date.now());
              setStep("code");
            }}
          />
        ) : (
          <CodeStep
            otpRef={otpRef}
            email={email.trim()}
            active={step === "code"}
            sentAt={sentAt}
            busy={busy}
            setBusy={setBusy}
            submitLabel="Sign in"
            // WorkOS Magic Auth codes expire in 10 minutes (documented).
            validFor="10 minutes"
            onBack={() => setStep("email")}
            verify={async (code) => {
              const result = await auth.verifyCode({ email: email.trim(), code });
              if (!result.error) rememberSignInMethod("code");
              return result;
            }}
            resend={async () => (await auth.sendCode(email.trim())).error}
            // A code for an email with no account creates one (the code proves
            // the address): a new account goes to onboarding.
            onVerified={(result) => enterAfterSignIn(result, navigate)}
          />
        )
      }
    </Steps>
  );
}

function EmailStep({
  email,
  onEmailChange,
  busy,
  setBusy,
  onSent,
}: {
  email: string;
  onEmailChange: (email: string) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onSent: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // A 429 holds sending for the server's Retry-After, with a live countdown.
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
    const { error: sendError } = await auth.sendCode(email.trim());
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
      <AuthHeading
        title="Sign in with a code"
        sub={`We’ll email you ${aDigitCode()}. No password needed.`}
      />
      <form
        noValidate
        onSubmit={onSubmit}
        className="flex flex-col gap-(--auth-gap)"
      >
        <Field
          label="Email"
          error={error}
          errorKey={attempt}
          className="enter-rise"
          style={delay(100)}
        >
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
        <Button
          type="submit"
          arrow
          loading={busy}
          disabled={wait.seconds > 0}
          loadingLabel="Sending code"
          className="enter-rise mt-1 w-full"
          style={delay(140)}
        >
          {wait.seconds > 0 ? (
            // The error above says why; the label counts down (not a live region).
            <span className="tabular-nums">Send again in {formatSeconds(wait.seconds)}</span>
          ) : (
            "Send code"
          )}
        </Button>
      </form>
      <p
        className="enter-fade mt-1 text-center text-[13.5px]"
        style={delay(200)}
      >
        <AuthLink to="/sign-in" className={linkClass}>
          Use your password instead
        </AuthLink>
      </p>
    </>
  );
}
