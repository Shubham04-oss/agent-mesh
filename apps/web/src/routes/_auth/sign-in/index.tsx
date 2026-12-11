import { useRef, useState, type FormEvent } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AuthHeading, AuthLink, Steps, delay } from "../../../components/auth/auth-shell";
import { CodeStep } from "../../../components/auth/code-step";
import { GoogleButton } from "../../../components/auth/google-button";
import { linkClass, quietLinkClass } from "../../../components/auth/link";
import { Button, Divider, Field, Input, PasswordInput, Shake } from "../../../components/ui";
import { auth, describeAuthError, type SignedIn } from "../../../lib/auth-client";
import { enterAfterSignIn } from "../../../lib/after-sign-in";
import { rememberSignInMethod } from "../../../lib/last-sign-in";
import { isEmail, useRedirectIfSignedIn } from "../../../lib/use-redirect-if-signed-in";
import { handOffEmail } from "../../../lib/email-handoff";

export const Route = createFileRoute("/_auth/sign-in/")({
  head: () => ({ meta: [{ title: "Sign in · oryxa" }] }),
  component: SignInPage,
});

type Errors = { email?: string; password?: string; pair?: string };

type Step = "password" | "verify";

/**
 * Password sign-in. When the server answers `verify_email` (the account's
 * email was never verified; it has emailed a code) the page moves to the
 * "Check your email" step. The server holds the pending state, so the step
 * only sends the email and the code.
 */
function SignInPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>("password");
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [sentAt, setSentAt] = useState(0);
  const otpRef = useRef<HTMLInputElement>(null);
  // While signing in, the light-speed warp (not the redirect) takes us home.
  useRedirectIfSignedIn({ enabled: !busy });

  // Not yet onboarded → /welcome (a scene change); everyone else keeps the
  // button busy through the warp into the workspace.
  const enter = (result: SignedIn) => enterAfterSignIn(result, navigate);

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
            onUnverified={() => {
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
            verify={async (code) => {
              const result = await auth.verify({ email: email.trim(), code });
              if (!result.error) rememberSignInMethod("email");
              return result;
            }}
            resend={async () => (await auth.resendVerification(email.trim())).error}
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
  onSignedIn: (result: SignedIn) => Promise<void>;
  /** The email was never verified; the server emailed a code. */
  onUnverified: () => void;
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
    const { data, error } = await auth.signInWithPassword({ email: email.trim(), password });
    if (error) {
      setBusy(false);
      // The same answer for a wrong password and an unknown email; it shows
      // under the password, with an offer to sign up.
      const pair = error.code === "invalid_credentials";
      const field = error.field === "email" ? "email" : "password";
      setErrors(pair ? { pair: describeAuthError(error) } : { [field]: describeAuthError(error) });
      setAttempt((n) => n + 1);
      if (field === "email" && !pair) emailRef.current?.focus();
      else passwordRef.current?.select();
      return;
    }
    if (data.status === "verify_email") {
      setBusy(false);
      onUnverified();
      return;
    }
    rememberSignInMethod("email");
    // The button stays busy through the warp; the workspace arrives out of it.
    await onSignedIn(data);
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
            // The server answers the same for a wrong password and an unknown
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
        <div className="-mt-2 flex justify-end">
          <AuthLink to="/forgot-password" className={quietLinkClass} onNavigate={() => handOffEmail(email)}>
            Forgot password?
          </AuthLink>
        </div>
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
