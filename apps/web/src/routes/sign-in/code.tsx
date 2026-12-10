import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { AuthHeading, AuthShell, Steps, delay } from "../../components/auth/auth-shell";
import { AuthSuccess } from "../../components/auth/auth-success";
import { linkClass } from "../../components/auth/link";
import { Button, Field, Input, OtpInput } from "../../components/ui";
import { authClient, describeAuthError } from "../../lib/auth-client";
import { rememberSignInMethod } from "../../lib/last-sign-in";
import { isEmail, useRedirectIfSignedIn } from "../../lib/use-redirect-if-signed-in";

export const Route = createFileRoute("/sign-in/code")({
  validateSearch: (search: Record<string, unknown>): { email?: string } =>
    typeof search.email === "string" && search.email ? { email: search.email } : {},
  head: () => ({ meta: [{ title: "Sign in with a code · oryxa" }] }),
  component: SignInCodePage,
});

const RESEND_SECONDS = 30;
type Step = "email" | "code" | "done";

function SignInCodePage() {
  const search = Route.useSearch();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState(search.email ?? "");
  const [busy, setBusy] = useState(false);
  // Set on every arrival at the code step, so the resend cooldown restarts.
  const [sentAt, setSentAt] = useState(0);
  const otpRef = useRef<HTMLInputElement>(null);
  // Hold the redirect while a code is checked, so the success step plays first.
  useRedirectIfSignedIn({ enabled: step !== "done" && !busy });

  return (
    <AuthShell
      scene={{
        set: "code",
        pill: { title: "Nothing leaves without a yes", sub: "Atlas asks before it acts for you" },
        headline: "Sign in without a password.",
        sub: "A fresh code every time, sent to your inbox.",
      }}
    >
      <Steps
        order={["email", "code", "done"] as const}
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
          ) : key === "code" ? (
            <CodeStep
              otpRef={otpRef}
              email={email.trim()}
              active={step === "code"}
              sentAt={sentAt}
              busy={busy}
              setBusy={setBusy}
              onBack={() => setStep("email")}
              onVerified={() => setStep("done")}
            />
          ) : (
            <AuthSuccess ready={step === "done"} title="You’re in" sub="Signed in with your code. Atlas has your workspace ready." />
          )
        }
      </Steps>
    </AuthShell>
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

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setAttempt((n) => n + 1);
    if (!isEmail(email)) {
      setError(email ? "Enter a valid email address." : "Enter your email.");
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    const { error: sendError } = await authClient.emailOtp.sendVerificationOtp({ email: email.trim(), type: "sign-in" });
    setBusy(false);
    if (sendError) {
      setError(describeAuthError(sendError));
      inputRef.current?.focus();
      return;
    }
    setError(null);
    onSent();
  }

  return (
    <>
      <AuthHeading title="Sign in with a code" sub="We’ll email you a 6-digit code. No password needed." />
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
        <Button type="submit" arrow loading={busy} loadingLabel="Sending code" className="enter-rise mt-1 w-full" style={delay(140)}>
          Send code
        </Button>
      </form>
      <p className="enter-fade mt-1 text-center text-[13.5px]" style={delay(200)}>
        <Link to="/sign-in" className={linkClass}>
          Use your password instead
        </Link>
      </p>
    </>
  );
}

const textButtonClass =
  "rounded-[4px] font-medium text-ink outline-none hover:underline hover:underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-50";

function CodeStep({
  otpRef,
  email,
  active,
  sentAt,
  busy,
  setBusy,
  onBack,
  onVerified,
}: {
  otpRef: RefObject<HTMLInputElement | null>;
  email: string;
  active: boolean;
  sentAt: number;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onBack: () => void;
  onVerified: () => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [resending, setResending] = useState(false);
  const cooldown = useCountdown(RESEND_SECONDS, sentAt);

  // A fresh visit to this step starts clean.
  useEffect(() => {
    if (!active) return;
    setCode("");
    setError(null);
  }, [active, sentAt]);

  async function verify(value: string) {
    if (busy) return;
    setAttempt((n) => n + 1);
    if (value.length !== 6) {
      setError("Enter all 6 digits.");
      otpRef.current?.focus();
      return;
    }
    setBusy(true);
    const { error: verifyError } = await authClient.signIn.emailOtp({ email, otp: value });
    if (verifyError) {
      setBusy(false);
      setError(describeAuthError(verifyError));
      setCode("");
      otpRef.current?.focus();
      return;
    }
    rememberSignInMethod("code");
    onVerified();
    setBusy(false);
  }

  async function resend() {
    setResending(true);
    const { error: sendError } = await authClient.emailOtp.sendVerificationOtp({ email, type: "sign-in" });
    setResending(false);
    setCode("");
    setAttempt((n) => n + 1);
    if (sendError) {
      setError(describeAuthError(sendError));
      return;
    }
    setError(null);
    cooldown.restart();
    otpRef.current?.focus();
  }

  return (
    <>
      <AuthHeading
        enter={false}
        title="Check your email"
        subId="code-sent-to"
        sub={
          <>
            Enter the 6-digit code we sent to <b className="font-medium break-all text-ink">{email}</b>. It works for 5 minutes.
          </>
        }
      />
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void verify(code);
        }}
        className="flex flex-col gap-(--auth-gap)"
      >
        <Field label="6-digit code" error={error} errorKey={attempt}>
          <OtpInput
            ref={otpRef}
            value={code}
            onChange={(value) => {
              setCode(value);
              if (error) setError(null);
            }}
            onComplete={(value) => void verify(value)}
            describedBy="code-sent-to"
          />
        </Field>
        <Button type="submit" arrow loading={busy} loadingLabel="Checking code" className="mt-1 w-full">
          Sign in
        </Button>
        <div className="flex items-center justify-between gap-3 text-[13.5px] text-ink-secondary">
          <button type="button" onClick={onBack} className={textButtonClass}>
            Use a different email
          </button>
          {cooldown.seconds > 0 ? (
            <span className="tabular-nums">Resend code in {formatSeconds(cooldown.seconds)}</span>
          ) : (
            <button type="button" onClick={() => void resend()} disabled={resending} className={textButtonClass}>
              {resending ? "Sending a new code" : "Resend code"}
            </button>
          )}
        </div>
      </form>
    </>
  );
}

function formatSeconds(total: number) {
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Seconds left on a cooldown that (re)starts whenever `startedAt` changes. */
function useCountdown(total: number, startedAt: number) {
  const [endsAt, setEndsAt] = useState(() => startedAt + total * 1000);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setEndsAt(startedAt + total * 1000);
    setNow(Date.now());
  }, [startedAt, total]);
  useEffect(() => {
    if (now >= endsAt) return;
    const timer = window.setTimeout(() => setNow(Date.now()), 250);
    return () => window.clearTimeout(timer);
  }, [now, endsAt]);
  return {
    seconds: Math.max(0, Math.ceil((endsAt - now) / 1000)),
    restart: () => {
      const t = Date.now();
      setEndsAt(t + total * 1000);
      setNow(t);
    },
  };
}
