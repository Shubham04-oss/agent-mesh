import { useRef, useState, type FormEvent } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { AuthHeading, AuthShell, Steps, delay } from "../../components/auth/auth-shell";
import { AuthSuccess } from "../../components/auth/auth-success";
import { GoogleButton } from "../../components/auth/google-button";
import { linkClass, quietLinkClass } from "../../components/auth/link";
import { Button, Divider, Field, Input, PasswordInput, Shake } from "../../components/ui";
import { authClient, describeAuthError } from "../../lib/auth-client";
import { rememberSignInMethod } from "../../lib/last-sign-in";
import { isEmail, useRedirectIfSignedIn } from "../../lib/use-redirect-if-signed-in";

export const Route = createFileRoute("/sign-in/")({
  head: () => ({ meta: [{ title: "Sign in · oryxa" }] }),
  component: SignInPage,
});

type Step = "form" | "done";
type Errors = { email?: string; password?: string; pair?: string };

function SignInPage() {
  const [step, setStep] = useState<Step>("form");
  const [busy, setBusy] = useState(false);
  const [firstName, setFirstName] = useState("");
  // Hold the redirect while signing in, so the success step plays first.
  useRedirectIfSignedIn({ enabled: step === "form" && !busy });

  return (
    <AuthShell
      scene={{
        set: "sign-in",
        pill: {
          title: "Atlas kept watch",
          sub: (
            <>
              <span className="text-attention">3 things</span> need you this morning
            </>
          ),
        },
        headline: "One crew. Every ask answered.",
        sub: "Your team and its agents, in one place.",
      }}
    >
      <Steps order={["form", "done"] as const} active={step}>
        {(key) =>
          key === "form" ? (
            <SignInForm
              busy={busy}
              setBusy={setBusy}
              onSignedIn={(name) => {
                setFirstName(name.split(" ")[0] ?? "");
                setStep("done");
              }}
            />
          ) : (
            <AuthSuccess
              ready={step === "done"}
              title={firstName ? `Welcome back, ${firstName}` : "Welcome back"}
              sub="Atlas kept watch while you were away."
            />
          )
        }
      </Steps>
    </AuthShell>
  );
}

function SignInForm({ busy, setBusy, onSignedIn }: { busy: boolean; setBusy: (busy: boolean) => void; onSignedIn: (name: string) => void }) {
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState("");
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
    const { data, error } = await authClient.signIn.email({ email: email.trim(), password });
    if (error) {
      setBusy(false);
      const pair = error.code === "INVALID_EMAIL_OR_PASSWORD";
      setErrors(pair ? { pair: describeAuthError(error) } : { password: describeAuthError(error) });
      setAttempt((n) => n + 1);
      passwordRef.current?.select();
      return;
    }
    rememberSignInMethod("email");
    onSignedIn(data?.user?.name ?? "");
    setBusy(false);
  }

  const clear = () => (errors.email || errors.password || errors.pair) && setErrors({});

  return (
    <>
      <AuthHeading title="Welcome back" sub="Sign in to pick up where your agents left off." />
      <GoogleButton label="Continue with Google" className="enter-rise w-full" style={delay(80)} />
      <Divider className="enter-fade" style={delay(120)}>
        or with email
      </Divider>

      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-(--auth-gap)">
        {/* One error covers the pair, so both fields shake together. */}
        <Shake active={Boolean(errors.pair)} trigger={attempt} className="flex flex-col gap-(--auth-gap)">
          <Field label="Email" error={errors.email} invalid={Boolean(errors.email || errors.pair)} errorKey={attempt} className="enter-rise" style={delay(150)}>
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
            error={errors.password ?? errors.pair}
            errorKey={attempt}
            shake={!errors.pair}
            className="enter-rise"
            style={delay(175)}
            labelAside={
              <Link to="/sign-in/code" search={email ? { email: email.trim() } : {}} className={quietLinkClass}>
                Email me a code instead
              </Link>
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
        <Link to="/sign-up" className={linkClass}>
          Create an account
        </Link>
      </p>
    </>
  );
}
