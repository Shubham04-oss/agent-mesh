import { useEffect, useRef, useState, type FormEvent } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AuthHeading, AuthLink, Steps, delay } from "../../components/auth/auth-shell";
import { CodeStep } from "../../components/auth/code-step";
import { GoogleButton } from "../../components/auth/google-button";
import { linkClass } from "../../components/auth/link";
import { PasswordMeter, scorePassword, strengthHelp } from "../../components/auth/password-strength";
import { Button, Divider, Field, Input, PasswordInput } from "../../components/ui";
import { authCall, authClient, describeAuthError, sendEmailVerificationCode, verifyEmailCode, type AuthError } from "../../lib/auth-client";
import { rememberSignInMethod } from "../../lib/last-sign-in";
import { isEmail, useRedirectIfSignedIn } from "../../lib/use-redirect-if-signed-in";
import { takeHandedOffEmail } from "../../lib/email-handoff";
import { needsOnboarding } from "../../lib/my-agent";
import { launchWarp } from "../../lib/warp";

export const Route = createFileRoute("/_auth/sign-up")({
  head: () => ({ meta: [{ title: "Create your account · oryxa" }] }),
  component: SignUpPage,
});

type Errors = { name?: string; email?: string; password?: string; form?: string };
type Step = "form" | "verify";

const MIN_PASSWORD = 8; // Better Auth's default minPasswordLength

/**
 * Sign-up, then email verification. The server answers sign-up the same way
 * whether or not the email already has an account (Better Auth's generic
 * response with requireEmailVerification), and no session exists until the
 * emailed code is checked. So the next step is always "Check your email",
 * for new and existing emails alike.
 */
function SignUpPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>("form");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentAt, setSentAt] = useState(0);
  const otpRef = useRef<HTMLInputElement>(null);
  // The server checks the code together with the account's password. It is
  // held in memory for this step only: never in the URL or storage.
  const passwordRef = useRef("");
  useRedirectIfSignedIn({ enabled: !busy });

  return (
    <Steps order={["form", "verify"] as const} active={step} focusTarget={(key) => (key === "verify" ? otpRef.current : undefined)}>
      {(key) =>
        key === "form" ? (
          <SignUpForm
            email={email}
            onEmailChange={setEmail}
            busy={busy}
            setBusy={setBusy}
            onSent={(password) => {
              passwordRef.current = password;
              setSentAt(Date.now());
              setStep("verify");
            }}
          />
        ) : (
          <CodeStep
            otpRef={otpRef}
            email={email.trim()}
            active={step === "verify"}
            sentAt={sentAt}
            busy={busy}
            setBusy={setBusy}
            submitLabel="Verify email"
            onBack={() => setStep("form")}
            verify={async (otp) => {
              const { error } = await verifyEmailCode({ email: email.trim(), otp, password: passwordRef.current });
              if (!error) {
                passwordRef.current = "";
                rememberSignInMethod("email");
              }
              return error;
            }}
            resend={async () => (await sendEmailVerificationCode(email.trim())).error}
            // A new account sets up its agent first (a scene change to /welcome);
            // the light-speed jump comes at the end of onboarding.
            onVerified={async () => {
              if (await needsOnboarding()) return void navigate({ to: "/welcome", replace: true });
              await launchWarp(() => navigate({ to: "/", replace: true }));
            }}
          />
        )
      }
    </Steps>
  );
}

/** Where a server error belongs: its own field, or the form as a whole. */
function routeSignUpError(error: AuthError): Errors {
  const message = describeAuthError(error);
  const code = error.code ?? "";
  if (code.startsWith("PASSWORD") || code === "INVALID_PASSWORD") return { password: message };
  if (code === "INVALID_EMAIL") return { email: message };
  if (code.includes("NAME")) return { name: message };
  return { form: message };
}

function SignUpForm({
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
  onSent: (password: string) => void;
}) {
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [attempt, setAttempt] = useState(0);

  // An email typed on sign-in ("No account yet? Create one") carries over.
  useEffect(() => {
    const handedOff = takeHandedOffEmail();
    if (handedOff) onEmailChange(handedOff);
    // once, on arrival
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function clear(key: keyof Errors) {
    if (errors[key] || errors.form) setErrors((x) => ({ ...x, [key]: undefined, form: undefined }));
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const next: Errors = {};
    if (!name.trim()) next.name = "Enter your name.";
    if (!isEmail(email)) next.email = email ? "Enter a valid email address." : "Enter your work email.";
    if (password.length < MIN_PASSWORD) next.password = "Use at least 8 characters.";
    setAttempt((n) => n + 1);
    setErrors(next);
    if (next.name) return nameRef.current?.focus();
    if (next.email) return emailRef.current?.focus();
    if (next.password) return passwordRef.current?.focus();

    setBusy(true);
    const { error } = await authCall(() => authClient.signUp.email({ name: name.trim(), email: email.trim(), password }));
    setBusy(false);
    // The same answer for a new and an existing email: always check your email.
    if (error && !error.code?.startsWith("USER_ALREADY_EXISTS")) {
      const routed = routeSignUpError(error);
      setAttempt((n) => n + 1);
      setErrors(routed);
      if (routed.name) nameRef.current?.focus();
      else if (routed.email) emailRef.current?.focus();
      else if (routed.password) passwordRef.current?.focus();
      return;
    }
    onSent(password);
  }

  return (
    <>
      <AuthHeading title="Create your account" sub="Free for your first crew. No card needed." />
      <GoogleButton label="Sign up with Google" className="enter-rise w-full" style={delay(80)} />
      <Divider className="enter-fade" style={delay(120)}>
        or with email
      </Divider>

      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-(--auth-gap)">
        <Field label="Full name" error={errors.name} errorKey={attempt} className="enter-rise" style={delay(150)}>
          <Input
            ref={nameRef}
            name="name"
            autoComplete="name"
            placeholder="Ada Lovelace"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              clear("name");
            }}
          />
        </Field>
        <Field label="Work email" error={errors.email} errorKey={attempt} className="enter-rise" style={delay(175)}>
          <Input
            ref={emailRef}
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            spellCheck={false}
            placeholder="you@company.com"
            value={email}
            onChange={(e) => {
              onEmailChange(e.target.value);
              clear("email");
            }}
          />
        </Field>
        <Field label="Password" error={errors.password} errorKey={attempt} help={strengthHelp(password)} className="enter-rise" style={delay(195)}>
          <div className="flex flex-col gap-2">
            <PasswordInput
              ref={passwordRef}
              name="password"
              autoComplete="new-password"
              placeholder="At least 8 characters"
              minLength={MIN_PASSWORD}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                clear("password");
              }}
            />
            <PasswordMeter strength={scorePassword(password)} />
          </div>
        </Field>
        {/* Errors that belong to no single field (server down, rate limit). */}
        <p role="alert" className="text-[12.5px] leading-[18px] text-danger empty:hidden">
          {errors.form ?? ""}
        </p>
        <Button type="submit" arrow loading={busy} loadingLabel="Creating your account" className="enter-rise mt-1 w-full" style={delay(215)}>
          Create account
        </Button>
      </form>

      <p className="enter-fade mt-1 text-center text-[13.5px] text-ink-secondary" style={delay(250)}>
        Already have an account?{" "}
        <AuthLink to="/sign-in" className={linkClass}>
          Sign in
        </AuthLink>
      </p>
    </>
  );
}
