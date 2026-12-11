import { useRef, useState, type FormEvent } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AuthHeading, AuthLink, Steps, delay } from "../../../components/auth/auth-shell";
import { CodeStep } from "../../../components/auth/code-step";
import { GoogleButton } from "../../../components/auth/google-button";
import { linkClass, quietLinkClass } from "../../../components/auth/link";
import { Button, Divider, Field, Input, PasswordInput, Shake } from "../../../components/ui";
import { authCall, authClient, describeAuthError, sendEmailVerificationCode, verifyEmailCode } from "../../../lib/auth-client";
import { rememberSignInMethod } from "../../../lib/last-sign-in";
import { isEmail, useRedirectIfSignedIn } from "../../../lib/use-redirect-if-signed-in";
import { launchWarp } from "../../../lib/warp";
import { needsOnboarding } from "../../../lib/my-agent";
import { handOffEmail } from "../../../lib/email-handoff";

export const Route = createFileRoute("/_auth/sign-in/")({
  head: () => ({ meta: [{ title: "Sign in · oryxa" }] }),
  component: SignInPage,
});

type Errors = { email?: string; password?: string; pair?: string };

type Step = "password" | "verify";

/**
 * Password sign-in. An account whose email was never verified (403
 * EMAIL_NOT_VERIFIED, only after a correct password) gets a fresh code and
 * moves to the "Check your email" step; the password stays in memory for the
 * verification, which the server checks together with the code.
 */
function SignInPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>("password");
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [sentAt, setSentAt] = useState(0);
  const otpRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef("");
  // While signing in, the light-speed warp (not the redirect) takes us home.
  useRedirectIfSignedIn({ enabled: !busy });

  // An agent not yet set up goes to onboarding (a scene change); everyone
  // else keeps the button busy through the warp into the workspace.
  const enter = async () => {
    if (await needsOnboarding()) return void navigate({ to: "/welcome", replace: true });
    await launchWarp(() => navigate({ to: "/", replace: true }));
  };

  return (
    <Steps order={["password", "verify"] as const} active={step} focusTarget={(key) => (key === "verify" ? otpRef.current : undefined)}>
      {(key) =>
        key === "password" ? (
          <SignInForm
            email={email}
            onEmailChange={setEmail}
            busy={busy}
            setBusy={setBusy}
            onSignedIn={enter}
            onUnverified={(password) => {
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
            backLabel="Back to sign in"
            onBack={() => setStep("password")}
            verify={async (otp) => {
              const { error } = await verifyEmailCode({ email: email.trim(), otp, password: passwordRef.current });
              if (!error) {
                passwordRef.current = "";
                rememberSignInMethod("email");
              }
              return error;
            }}
            resend={async () => (await sendEmailVerificationCode(email.trim())).error}
            onVerified={enter}
          />
        )
      }
    </Steps>
  );
}

function SignInForm({
  email,
  onEmailChange: setEmail,
  busy,
  setBusy,
  onSignedIn,
  onUnverified,
}: {
  email: string;
  onEmailChange: (email: string) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onSignedIn: () => Promise<void>;
  /** The password was right but the email was never verified; a fresh code was sent. */
  onUnverified: (password: string) => void;
}) {
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [attempt, setAttempt] = useState(0);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const next: Errors = {};
    if (!isEmail(email)) next.email = email ? "Enter a valid email address." : "Enter your email.";
    if (!password) next.password = "Enter your password.";
    setAttempt((n) => n + 1);
    setErrors(next);
    if (next.email) return emailRef.current?.focus();
    if (next.password) return passwordRef.current?.focus();

    setBusy(true);
    const { error } = await authCall(() => authClient.signIn.email({ email: email.trim(), password }));
    if (error?.code === "EMAIL_NOT_VERIFIED") {
      const { error: sendError } = await sendEmailVerificationCode(email.trim());
      setBusy(false);
      if (sendError) {
        setErrors({ password: describeAuthError(sendError) });
        setAttempt((n) => n + 1);
        return;
      }
      onUnverified(password);
      return;
    }
    if (error) {
      setBusy(false);
      const pair = error.code === "INVALID_EMAIL_OR_PASSWORD";
      setErrors(pair ? { pair: describeAuthError(error) } : { password: describeAuthError(error) });
      setAttempt((n) => n + 1);
      passwordRef.current?.select();
      return;
    }
    rememberSignInMethod("email");
    // The button stays busy through the warp; the workspace arrives out of it.
    await onSignedIn();
  }

  const clear = () => (errors.email || errors.password || errors.pair) && setErrors({});

  return (
    <div className="flex flex-col gap-(--auth-gap)">
      <AuthHeading title="Welcome back" sub="Sign in to pick up where your agents left off." />
      <GoogleButton label="Continue with Google" className="enter-rise w-full" style={delay(80)} />
      <Divider className="enter-fade" style={delay(120)}>
        or with email
      </Divider>

      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-(--auth-gap)">
        {/* One error covers the pair, so both fields shake together. */}
        <Shake active={Boolean(errors.pair)} trigger={attempt} className="flex flex-col gap-(--auth-gap)">
          <Field
            label="Email"
            error={errors.email}
            invalid={Boolean(errors.email || errors.pair)}
            // The pair error shows under the password; the email points at it.
            describedBy={errors.pair ? "sign-in-password-message" : undefined}
            errorKey={attempt}
            className="enter-rise"
            style={delay(150)}
          >
            <Input
              ref={emailRef}
              type="email"
              name="email"
              autoComplete="username"
              inputMode="email"
              spellCheck={false}
              placeholder="you@company.com"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                clear();
              }}
            />
          </Field>
          <Field
            label="Password"
            id="sign-in-password"
            error={errors.password ?? errors.pair}
            // Better Auth answers the same for a wrong password and an unknown
            // email (so nobody can probe which emails have accounts); we never
            // say which. We always offer sign-up instead.
            errorAction={
              errors.pair ? (
                <>
                  No account yet?{" "}
                  <AuthLink to="/sign-up" className={linkClass} onNavigate={() => handOffEmail(email)}>
                    Create one
                  </AuthLink>
                </>
              ) : undefined
            }
            errorKey={attempt}
            shake={!errors.pair}
            className="enter-rise"
            style={delay(175)}
            labelAside={
              <AuthLink to="/sign-in/code" className={quietLinkClass} onNavigate={() => handOffEmail(email)}>
                Email me a code instead
              </AuthLink>
            }
          >
            <PasswordInput
              ref={passwordRef}
              name="password"
              autoComplete="current-password"
              placeholder="Your password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                clear();
              }}
            />
          </Field>
        </Shake>
        <Button type="submit" arrow loading={busy} loadingLabel="Signing in" className="enter-rise mt-1 w-full" style={delay(200)}>
          Sign in
        </Button>
      </form>

      <p className="enter-fade mt-1 text-center text-[13.5px] text-ink-secondary" style={delay(240)}>
        New to oryxa?{" "}
        <AuthLink to="/sign-up" className={linkClass}>
          Create an account
        </AuthLink>
      </p>
    </div>
  );
}
