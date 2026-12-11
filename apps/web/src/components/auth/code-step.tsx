import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { EMAIL_CODE_LENGTH } from "@agent-mesh/shared/auth";
import { Button, Field, OtpInput } from "../ui";
import { describeAuthError, type AuthError, type AuthResult, type SignedIn } from "../../lib/auth-client";
import { AuthHeading } from "./auth-shell";

export const RESEND_SECONDS = 30;

/** "a 6-digit code" / "an 8-digit code": the article follows how the number is said. */
export function aDigitCode(digits: number = EMAIL_CODE_LENGTH): string {
  const an = digits === 8 || digits === 11 || digits === 18 || String(digits).startsWith("8");
  return `${an ? "an" : "a"} ${digits}-digit code`;
}

const textButtonClass =
  "rounded-[4px] font-medium text-ink outline-none hover:underline hover:underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-50";

/**
 * "Check your email": the emailed code, used by sign-in with a code and by
 * sign-up's email verification. The code is EMAIL_CODE_LENGTH digits, the
 * same constant the server's emailOTP plugin uses. A full code submits
 * itself; resend is held for RESEND_SECONDS after each send, or for the
 * server's Retry-After when it answers 429.
 */
export function CodeStep({
  otpRef,
  email,
  active,
  sentAt,
  busy,
  setBusy,
  submitLabel,
  validFor,
  backLabel = "Use a different email",
  onBack,
  verify,
  resend,
  onVerified,
}: {
  otpRef: RefObject<HTMLInputElement | null>;
  email: string;
  active: boolean;
  /** Bump when a code is sent, to restart the resend cooldown and clear the step. */
  sentAt: number;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  submitLabel: ReactNode;
  /**
   * How long the code works, when the provider documents it (WorkOS Magic
   * Auth: 10 minutes). Left out when it isn't documented, rather than guessed.
   */
  validFor?: string;
  backLabel?: string;
  onBack: () => void;
  /** Checks the code with the server. */
  verify: (code: string) => Promise<AuthResult<SignedIn>>;
  /** Sends a new code; returns the error, or null. */
  resend: () => Promise<AuthError | null>;
  /** Runs after a good code; the button stays busy through it. */
  onVerified: (result: SignedIn) => Promise<void>;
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

  async function check(value: string) {
    if (busy) return;
    setAttempt((n) => n + 1);
    if (value.length !== EMAIL_CODE_LENGTH) {
      setError(`Enter all ${EMAIL_CODE_LENGTH} digits.`);
      otpRef.current?.focus();
      return;
    }
    setBusy(true);
    const { data, error: verifyError } = await verify(value);
    if (verifyError) {
      setBusy(false);
      // Rate limited: resend waits out the server's Retry-After too.
      if (verifyError.status === 429) cooldown.restart(verifyError.retryAfter);
      setError(describeAuthError(verifyError));
      setCode("");
      otpRef.current?.focus();
      return;
    }
    await onVerified(data);
  }

  async function onResend() {
    setResending(true);
    const sendError = await resend();
    setResending(false);
    setCode("");
    setAttempt((n) => n + 1);
    if (sendError) {
      setError(describeAuthError(sendError));
      if (sendError.status === 429) cooldown.restart(sendError.retryAfter);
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
            Enter the {EMAIL_CODE_LENGTH}-digit code we sent to <b className="font-medium break-all text-ink">{email}</b>.
            {validFor ? ` It works for ${validFor}.` : null}
          </>
        }
      />
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void check(code);
        }}
        className="flex flex-col gap-(--auth-gap)"
      >
        <Field label={`${EMAIL_CODE_LENGTH}-digit code`} error={error} errorKey={attempt}>
          <OtpInput
            ref={otpRef}
            value={code}
            onChange={(value) => {
              setCode(value);
              if (error) setError(null);
            }}
            onComplete={(value) => void check(value)}
            describedBy="code-sent-to"
          />
        </Field>
        <Button type="submit" arrow loading={busy} loadingLabel="Checking code" className="mt-1 w-full">
          {submitLabel}
        </Button>
        <div className="flex items-center justify-between gap-3 text-[13.5px] text-ink-secondary">
          <button type="button" onClick={onBack} className={textButtonClass} disabled={busy}>
            {backLabel}
          </button>
          {cooldown.seconds > 0 ? (
            <span className="tabular-nums">Resend code in {formatSeconds(cooldown.seconds)}</span>
          ) : (
            <button type="button" onClick={() => void onResend()} disabled={resending || busy} className={textButtonClass}>
              {resending ? "Sending a new code" : "Resend code"}
            </button>
          )}
        </div>
      </form>
    </>
  );
}

export function formatSeconds(total: number) {
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Seconds left on a cooldown that (re)starts whenever `startedAt` changes. */
export function useCountdown(total: number, startedAt: number) {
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
    /** Restarts the wait: `seconds` (e.g. a Retry-After), or the full cooldown. */
    restart: (seconds: number = total) => {
      const t = Date.now();
      setEndsAt(t + seconds * 1000);
      setNow(t);
    },
  };
}
