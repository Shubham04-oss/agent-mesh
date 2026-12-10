import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { AnimatePresence, LazyMotion, domAnimation, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { AuthHeading, AuthShell } from "../../components/auth/auth-shell";
import { linkClass } from "../../components/auth/link";
import { ArrowLeftIcon, Button, Field, Input, OtpInput, SuccessCheck } from "../../components/ui";
import { authClient, describeAuthError } from "../../lib/auth-client";
import { isEmail, useRedirectIfSignedIn } from "../../lib/use-redirect-if-signed-in";

export const Route = createFileRoute("/sign-in/code")({
  validateSearch: (search: Record<string, unknown>): { email?: string } =>
    typeof search.email === "string" && search.email ? { email: search.email } : {},
  head: () => ({ meta: [{ title: "Sign in with a code · oryxa" }] }),
  component: SignInCodePage,
});

const CODE_LENGTH = 6;
const RESEND_SECONDS = 30;
/** How long the success check plays before we leave the page. */
const SUCCESS_HOLD_MS = 1100;

type Step = "email" | "code" | "done";

function SignInCodePage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const [step, setStepState] = useState<Step>("email");
  // The page-load entrance plays once; after that StepSwap owns the motion.
  const [swapped, setSwapped] = useState(false);
  const setStep = (next: Step) => {
    setSwapped(true);
    setStepState(next);
  };
  // Hold the redirect from the moment a code is checked, so the success
  // check plays before we leave (the session can land before step "done").
  const [verifying, setVerifying] = useState(false);
  useRedirectIfSignedIn({ enabled: !verifying && step !== "done" });
  const [email, setEmail] = useState(search.email ?? "");

  const heading: Record<Step, { title: string; sub: ReactNode }> = {
    email: { title: "Sign in with a code", sub: "We'll email you a 6-digit code. No password needed." },
    code: {
      title: "Check your email",
      sub: (
        <>
          Enter the code we sent to <span className="font-medium break-all text-ink">{email.trim()}</span>. It expires in 5
          minutes.
        </>
      ),
    },
    done: { title: "You're in", sub: "Taking you to your crew." },
  };

  return (
    <AuthShell
      scene={{
        pill: { lead: "Atlas kept watch", rest: "3 things need you this morning", tone: "attention" },
        headline: "One crew. Every ask answered.",
        sub: "Your team and its agents, in one place.",
      }}
    >
      <StepSwap stepKey={step}>
        <div className="flex flex-col gap-(--auth-gap)">
          <AuthHeading title={heading[step].title} sub={heading[step].sub} enter={!swapped} />
          {step === "email" ? (
            <EmailStep email={email} enter={!swapped} onEmailChange={setEmail} onSent={() => setStep("code")} />
          ) : step === "code" ? (
            <CodeStep
              email={email.trim()}
              onBack={() => setStep("email")}
              onVerifying={setVerifying}
              onVerified={() => {
                setStep("done");
                window.setTimeout(() => void navigate({ to: "/", replace: true }), SUCCESS_HOLD_MS);
              }}
            />
          ) : (
            <div className="grid place-items-center py-6 text-live">
              <SuccessCheck label="Signed in" />
            </div>
          )}
        </div>
      </StepSwap>
    </AuthShell>
  );
}

/**
 * Step 1 ↔ step 2 swap (transitions.dev page side-by-side): the new step
 * slides 8px in from its side out of a 3px blur over 250ms; the old one
 * leaves faster (150ms). Reduced motion: a plain cross-fade.
 */
function StepSwap({ stepKey, children }: { stepKey: Step; children: ReactNode }) {
  const reduce = useReducedMotion();
  const x = reduce ? 0 : 8;
  const blur = reduce ? "blur(0px)" : "blur(3px)";
  return (
    <LazyMotion features={domAnimation} strict>
      <AnimatePresence mode="wait" initial={false}>
        <m.div
          key={stepKey}
          initial={{ opacity: 0, x, filter: blur }}
          animate={{ opacity: 1, x: 0, filter: "blur(0px)", transition: { duration: 0.25, ease: [0.22, 1, 0.36, 1] } }}
          exit={{ opacity: 0, x: -x, filter: blur, transition: { duration: 0.15, ease: [0.22, 1, 0.36, 1] } }}
        >
          {children}
        </m.div>
      </AnimatePresence>
    </LazyMotion>
  );
}

function EmailStep({
  email,
  enter,
  onEmailChange,
  onSent,
}: {
  email: string;
  enter: boolean;
  onEmailChange: (email: string) => void;
  onSent: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setAttempt((n) => n + 1);
    if (!isEmail(email)) {
      setError(email ? "Enter a valid email address." : "Enter your email.");
      inputRef.current?.focus();
      return;
    }
    setPending(true);
    const { error: sendError } = await authClient.emailOtp.sendVerificationOtp({ email: email.trim(), type: "sign-in" });
    setPending(false);
    if (sendError) {
      setError(describeAuthError(sendError));
      inputRef.current?.focus();
      return;
    }
    onSent();
  }

  return (
    <form noValidate onSubmit={onSubmit} className={enter ? "auth-enter flex flex-col gap-(--auth-gap)" : "flex flex-col gap-(--auth-gap)"}
      style={{ "--i": 2 } as CSSProperties}
    >
      <Field label="Email" error={error} errorKey={attempt}>
        <Input
          ref={inputRef}
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          spellCheck={false}
          placeholder="you@company.com"
          autoFocus
          value={email}
          onChange={(e) => {
            onEmailChange(e.target.value);
            if (error) setError(null);
          }}
        />
      </Field>
      <Button type="submit" arrow loading={pending} className="mt-1 w-full">
        Send code
      </Button>
      <p className="mt-2 text-center text-[14px] text-ink-muted">
        Rather use your password?{" "}
        <Link to="/sign-in" className={linkClass}>
          Sign in
        </Link>
      </p>
    </form>
  );
}

function CodeStep({
  email,
  onBack,
  onVerifying,
  onVerified,
}: {
  email: string;
  onBack: () => void;
  onVerifying: (verifying: boolean) => void;
  onVerified: () => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [resending, setResending] = useState(false);
  const cooldown = useCountdown(RESEND_SECONDS);

  async function verify(value: string) {
    if (pending) return;
    setAttempt((n) => n + 1);
    if (value.length !== CODE_LENGTH) {
      setError("Enter all 6 digits.");
      return;
    }
    setPending(true);
    onVerifying(true);
    const { error: verifyError } = await authClient.signIn.emailOtp({ email, otp: value });
    setPending(false);
    if (verifyError) {
      onVerifying(false);
      setError(describeAuthError(verifyError));
      setCode("");
      return;
    }
    onVerified();
  }

  async function resend() {
    setResending(true);
    const { error: sendError } = await authClient.emailOtp.sendVerificationOtp({ email, type: "sign-in" });
    setResending(false);
    setCode("");
    if (sendError) {
      setAttempt((n) => n + 1);
      setError(describeAuthError(sendError));
      return;
    }
    setError(null);
    cooldown.restart();
  }

  return (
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
          autoFocus
          value={code}
          onChange={(value) => {
            setCode(value);
            if (error) setError(null);
          }}
          onComplete={(value) => void verify(value)}
        />
      </Field>
      <Button type="submit" arrow loading={pending} className="mt-1 w-full">
        Sign in
      </Button>
      <div className="flex items-center justify-between gap-3">
        <Button variant="quiet" size="sm" icon={<ArrowLeftIcon strokeWidth={1.5} aria-hidden />} onClick={onBack}>
          Use a different email
        </Button>
        <Button variant="quiet" size="sm" onClick={() => void resend()} disabled={cooldown.seconds > 0} loading={resending}>
          {cooldown.seconds > 0 ? (
            <span>
              Resend in <span className="inline-block min-w-[2ch] text-start tabular-nums">{cooldown.seconds}s</span>
            </span>
          ) : (
            "Resend code"
          )}
        </Button>
      </div>
    </form>
  );
}

/** Seconds left on a cooldown that starts on mount. */
function useCountdown(total: number) {
  const [endsAt, setEndsAt] = useState(() => Date.now() + total * 1000);
  const [now, setNow] = useState(() => Date.now());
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
