import { useRef, useState, type FormEvent } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { AuthHeading, AuthShell, Steps, delay } from "../components/auth/auth-shell";
import { AuthSuccess } from "../components/auth/auth-success";
import { GoogleButton } from "../components/auth/google-button";
import { linkClass } from "../components/auth/link";
import { PasswordMeter, scorePassword, strengthHelp } from "../components/auth/password-strength";
import { Button, Divider, Field, Input, PasswordInput } from "../components/ui";
import { authClient, describeAuthError } from "../lib/auth-client";
import { rememberSignInMethod } from "../lib/last-sign-in";
import { isEmail, useRedirectIfSignedIn } from "../lib/use-redirect-if-signed-in";

export const Route = createFileRoute("/sign-up")({
  head: () => ({ meta: [{ title: "Create your account · oryxa" }] }),
  component: SignUpPage,
});

type Step = "form" | "done";
type Errors = { name?: string; email?: string; password?: string };

const MIN_PASSWORD = 8; // Better Auth's default minPasswordLength

function SignUpPage() {
  const [step, setStep] = useState<Step>("form");
  const [busy, setBusy] = useState(false);
  const [firstName, setFirstName] = useState("");
  useRedirectIfSignedIn({ enabled: step === "form" && !busy });

  return (
    <AuthShell
      scene={{
        set: "sign-up",
        pill: { title: "Atlas is ready", sub: "Say hi once you’re in" },
        headline: "Hire your first agent in a minute.",
        sub: "It learns your tools, then gets to work.",
      }}
    >
      <Steps order={["form", "done"] as const} active={step}>
        {(key) =>
          key === "form" ? (
            <SignUpForm
              busy={busy}
              setBusy={setBusy}
              onSignedUp={(name) => {
                setFirstName(name.split(" ")[0] ?? "");
                setStep("done");
              }}
            />
          ) : (
            <AuthSuccess
              ready={step === "done"}
              title={firstName ? `You’re in, ${firstName}` : "You’re in"}
              sub="Atlas is setting up your workspace."
            />
          )
        }
      </Steps>
    </AuthShell>
  );
}

function SignUpForm({ busy, setBusy, onSignedUp }: { busy: boolean; setBusy: (busy: boolean) => void; onSignedUp: (name: string) => void }) {
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [attempt, setAttempt] = useState(0);

  function clear(key: keyof Errors) {
    if (errors[key]) setErrors((x) => ({ ...x, [key]: undefined }));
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
    const { error } = await authClient.signUp.email({ name: name.trim(), email: email.trim(), password });
    if (error) {
      setBusy(false);
      const message = describeAuthError(error);
      setAttempt((n) => n + 1);
      if (error.code?.startsWith("PASSWORD")) {
        setErrors({ password: message });
        passwordRef.current?.focus();
      } else {
        setErrors({ email: message });
        emailRef.current?.focus();
      }
      return;
    }
    rememberSignInMethod("email");
    onSignedUp(name.trim());
    setBusy(false);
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
              setEmail(e.target.value);
              clear("email");
            }}
          />
        </Field>
        <Field
          label="Password"
          error={errors.password}
          errorKey={attempt}
          help={strengthHelp(password)}
          className="enter-rise"
          style={delay(195)}
        >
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
        <Button type="submit" arrow loading={busy} loadingLabel="Creating your account" className="enter-rise mt-1 w-full" style={delay(215)}>
          Create account
        </Button>
      </form>

      <p className="enter-fade mt-1 text-center text-[13.5px] text-ink-secondary" style={delay(250)}>
        Already have an account?{" "}
        <Link to="/sign-in" className={linkClass}>
          Sign in
        </Link>
      </p>
    </>
  );
}
