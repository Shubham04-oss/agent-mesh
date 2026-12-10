import { useRef, useState, type CSSProperties, type FormEvent } from "react";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { AuthHeading, AuthShell } from "../../components/auth/auth-shell";
import { Button, Divider, Field, Input, PasswordInput } from "../../components/ui";
import { authClient, describeAuthError } from "../../lib/auth-client";
import { isEmail, useRedirectIfSignedIn } from "../../lib/use-redirect-if-signed-in";
import { GoogleButton } from "../../components/auth/google-button";
import { linkClass } from "../../components/auth/link";

export const Route = createFileRoute("/sign-in/")({
  head: () => ({ meta: [{ title: "Sign in · oryxa" }] }),
  component: SignInPage,
});

type Errors = { email?: string; password?: string };

function SignInPage() {
  useRedirectIfSignedIn();
  const navigate = useNavigate();
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const next: Errors = {};
    if (!isEmail(email)) next.email = email ? "Enter a valid email address." : "Enter your email.";
    if (!password) next.password = "Enter your password.";
    setAttempt((n) => n + 1);
    setErrors(next);
    if (next.email) return emailRef.current?.focus();
    if (next.password) return passwordRef.current?.focus();

    setPending(true);
    const { error } = await authClient.signIn.email({ email: email.trim(), password });
    setPending(false);
    if (error) {
      setErrors({ password: describeAuthError(error) });
      setAttempt((n) => n + 1);
      passwordRef.current?.select();
      return;
    }
    await navigate({ to: "/", replace: true });
  }

  return (
    <AuthShell
      scene={{
        pill: { lead: "Atlas kept watch", rest: "3 things need you this morning", tone: "attention" },
        headline: "One crew. Every ask answered.",
        sub: "Your team and its agents, in one place.",
      }}
    >
      <AuthHeading title="Welcome back" sub="Sign in to pick up where your agents left off." />

      <div className="auth-enter flex flex-col gap-(--auth-gap)" style={{ "--i": 2 } as CSSProperties}>
        <GoogleButton label="Continue with Google" />
        <Divider>or with email</Divider>

        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-(--auth-gap)">
          <Field label="Email" error={errors.email} errorKey={attempt}>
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
                if (errors.email) setErrors((x) => ({ ...x, email: undefined }));
              }}
            />
          </Field>
          <Field
            label="Password"
            error={errors.password}
            errorKey={attempt}
            labelAside={
              <Link to="/sign-in/code" search={email ? { email: email.trim() } : {}} className={`${linkClass} text-[12.5px] leading-[18px]`}>
                Email me a code
              </Link>
            }
          >
            <PasswordInput
              ref={passwordRef}
              name="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (errors.password) setErrors((x) => ({ ...x, password: undefined }));
              }}
            />
          </Field>
          <Button type="submit" arrow loading={pending} className="mt-1 w-full">
            Sign in
          </Button>
        </form>

        <p className="mt-2 text-center text-[14px] text-ink-muted">
          New to oryxa?{" "}
          <Link to="/sign-up" className={linkClass}>
            Create an account
          </Link>
        </p>
      </div>
    </AuthShell>
  );
}
