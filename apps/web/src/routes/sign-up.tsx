import { useRef, useState, type CSSProperties, type FormEvent } from "react";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { AuthHeading, AuthShell } from "../components/auth/auth-shell";
import { GoogleButton } from "../components/auth/google-button";
import { linkClass } from "../components/auth/link";
import { PasswordMeter, scorePassword, strengthLabel } from "../components/auth/password-strength";
import { Button, Divider, Field, Input, PasswordInput } from "../components/ui";
import { authClient, describeAuthError } from "../lib/auth-client";
import { isEmail, useRedirectIfSignedIn } from "../lib/use-redirect-if-signed-in";

export const Route = createFileRoute("/sign-up")({
  head: () => ({ meta: [{ title: "Create your account · oryxa" }] }),
  component: SignUpPage,
});

type Errors = { name?: string; email?: string; password?: string };

const MIN_PASSWORD = 8; // Better Auth's default minPasswordLength

function SignUpPage() {
  useRedirectIfSignedIn();
  const navigate = useNavigate();
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const strength = scorePassword(password);

  function clear(key: keyof Errors) {
    if (errors[key]) setErrors((x) => ({ ...x, [key]: undefined }));
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const next: Errors = {};
    if (!name.trim()) next.name = "Enter your name.";
    if (!isEmail(email)) next.email = email ? "Enter a valid email address." : "Enter your work email.";
    if (password.length < MIN_PASSWORD) next.password = "Use at least 8 characters.";
    setAttempt((n) => n + 1);
    setErrors(next);
    if (next.name) return nameRef.current?.focus();
    if (next.email) return emailRef.current?.focus();
    if (next.password) return passwordRef.current?.focus();

    setPending(true);
    const { error } = await authClient.signUp.email({ name: name.trim(), email: email.trim(), password });
    setPending(false);
    if (error) {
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
    await navigate({ to: "/", replace: true });
  }

  return (
    <AuthShell
      scene={{
        pill: { lead: "Scout is ready", rest: "Say hi once you're in", tone: "live" },
        headline: "Hire your first agent in a minute.",
        sub: "It learns your tools, then gets to work.",
      }}
    >
      <AuthHeading title="Create your account" sub="Free for your first crew. No card needed." />

      <div className="auth-enter flex flex-col gap-(--auth-gap)" style={{ "--i": 2 } as CSSProperties}>
        <GoogleButton label="Sign up with Google" />
        <Divider>or with email</Divider>

        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-(--auth-gap)">
          <Field label="Full name" error={errors.name} errorKey={attempt}>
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
          <Field label="Work email" error={errors.email} errorKey={attempt}>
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
          <Field label="Password" error={errors.password} errorKey={attempt} help={strengthLabel[strength]}>
            <div className="flex flex-col gap-2.5">
              <PasswordInput
                ref={passwordRef}
                name="password"
                autoComplete="new-password"
                minLength={MIN_PASSWORD}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  clear("password");
                }}
              />
              <PasswordMeter strength={strength} />
            </div>
          </Field>
          <Button type="submit" arrow loading={pending} className="mt-1 w-full">
            Create account
          </Button>
        </form>

        <p className="mt-2 text-center text-[14px] text-ink-muted">
          Already have an account?{" "}
          <Link to="/sign-in" className={linkClass}>
            Sign in
          </Link>
        </p>
      </div>
    </AuthShell>
  );
}
