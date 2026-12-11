import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { AuthHeading, Steps } from "../../components/auth/auth-shell";
import { ONBOARDING_APPS, type OnboardingApp } from "../../components/onboarding/app-logos";
import { ArrowLeftIcon, Button, Field, Input, SpinnerIcon } from "../../components/ui";
import { auth, useSession } from "../../lib/auth-client";
import { fetchConnectedToolkits, loadMyAgent, patchMyAgent, startComposioConnect } from "../../lib/my-agent";
import {
  AVATARS,
  clearOnboardingProgress,
  POLICIES,
  STEPS,
  displayName,
  onboardingState,
  resetOnboarding,
  restoreOnboardingProgress,
  saveOnboardingProgress,
  updateOnboarding,
  useOnboarding,
  type ConnectState,
  type OnboardingStep,
} from "../../lib/onboarding";
import { launchWarp, useWarpPhase } from "../../lib/warp";

export const Route = createFileRoute("/_auth/welcome")({
  head: () => ({ meta: [{ title: "Set up your agent · oryxa" }] }),
  component: WelcomePage,
});

const NAME_MAX = 24;
const textButtonClass =
  "rounded-[4px] text-[13.5px] font-medium text-ink-secondary outline-none hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

/**
 * Onboarding (owner's Onboarding design), three steps in the auth frame:
 * name your agent and pick its moon, connect apps, choose how much it does
 * alone. The scene on the right (components/onboarding/orbit-scene.tsx)
 * follows the same store. Launch saves, then takes the light-speed jump
 * from the moon into the workspace.
 */
type Gate = "checking" | "ready" | "unavailable";

/** Names the server gives a new personal agent; onboarding may replace these. */
const PROVISIONED_NAME = /(?:'s Agent|^My Personal Agent)$/;

function WelcomePage() {
  const navigate = useNavigate();
  const session = useSession();
  const { step, name, policy } = useOnboarding();
  const [agentId, setAgentId] = useState<string | null>(null);
  // Nothing of the form shows until we know this user belongs here, so no
  // step flashes before a redirect.
  const [gate, setGate] = useState<Gate>("checking");
  const [retry, setRetry] = useState(0);
  const warping = useWarpPhase() !== "idle";
  const launching = useRef(false);
  const restored = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);

  // Fresh visit: start over. Back from a Connect redirect: restore. Once per
  // mount (the saved progress is read once, so a second run would reset it).
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    restored.current = restoreOnboardingProgress();
    if (!restored.current) resetOnboarding();
  }, []);

  // Signed out → sign in. Already onboarded → the workspace. No agent in the
  // active workspace → a way out. Otherwise read real connections.
  useEffect(() => {
    if (session.isPending) return;
    if (!session.data) {
      void navigate({ to: "/sign-in", replace: true });
      return;
    }
    let cancelled = false;
    void (async () => {
      const result = await loadMyAgent();
      if (cancelled || launching.current) return;
      if (result.status !== "ok") {
        setGate("unavailable");
        return;
      }
      const agent = result.agent;
      if (agent.onboardedAt) {
        void navigate({ to: "/", replace: true });
        return;
      }
      setAgentId(agent.id);
      // Keep a name the owner already gave their agent; only the server's
      // placeholder is replaced by the suggestion.
      if (!restored.current && !PROVISIONED_NAME.test(agent.name)) updateOnboarding({ name: agent.name.slice(0, NAME_MAX) });
      setGate("ready");
      await readConnections(agent.id, () => cancelled);
    })();
    return () => {
      cancelled = true;
    };
  }, [session.isPending, session.data, navigate, retry]);

  // Back from Composio's page via the browser's Back button restores this
  // page from the bfcache: free a stuck Connect and read connections again.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      updateOnboarding((prev) => ({
        apps: Object.fromEntries(Object.entries(prev.apps).map(([slug, state]) => [slug, state === "busy" ? "idle" : state])),
      }));
      if (agentId) void readConnections(agentId, () => false);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [agentId]);

  const index = STEPS.indexOf(step);
  const go = (next: OnboardingStep) => updateOnboarding({ step: next });

  async function launch() {
    const trimmed = name.trim();
    launching.current = true;
    try {
      await patchMyAgent({ name: trimmed, avatar: onboardingState().avatar, approvalPolicy: policy, onboarded: true });
    } catch {
      launching.current = false;
      toast.error("We couldn’t save your agent. Try again.", { id: "onboarding-save" });
      return;
    }
    // Saved: nothing from this run should be restored on a later visit.
    clearOnboardingProgress();
    await launchWarp(() => navigate({ to: "/", replace: true }));
  }

  if (gate === "checking") {
    return (
      <p role="status" aria-busy="true" className="sr-only">
        Loading
      </p>
    );
  }
  if (gate === "unavailable") {
    return <Unavailable onRetry={() => (setGate("checking"), setRetry((n) => n + 1))} />;
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex h-5 items-center justify-between">
        <div className="ob-progress" aria-hidden>
          {STEPS.map((key, i) => (
            <i key={key} data-on={i <= index} />
          ))}
        </div>
        <button
          type="button"
          className={`ob-back inline-flex items-center gap-1.5 ${textButtonClass}`}
          data-on={index > 0}
          onClick={() => index > 0 && go(STEPS[index - 1]!)}
          disabled={warping}
        >
          <ArrowLeftIcon aria-hidden className="size-3.5" />
          Back
        </button>
      </div>
      <p className="sr-only" aria-live="polite">
        Step {index + 1} of {STEPS.length}
      </p>

      <Steps order={STEPS} active={step}>
        {(key) =>
          key === "name" ? (
            <NameStep nameRef={nameRef} onContinue={() => go("apps")} />
          ) : key === "apps" ? (
            <AppsStep agentId={agentId} onContinue={() => go("autonomy")} />
          ) : (
            <AutonomyStep onLaunch={launch} />
          )
        }
      </Steps>
    </div>
  );
}

/** Merges the agent's live Composio connections into the Connect rows. */
async function readConnections(agentId: string, cancelled: () => boolean) {
  const connected = await fetchConnectedToolkits(agentId);
  if (cancelled() || connected.length === 0) return;
  updateOnboarding((prev) => ({
    apps: { ...prev.apps, ...Object.fromEntries(connected.map((slug) => [slug, "done" as ConnectState])) },
  }));
}

/**
 * No personal agent in the active workspace (e.g. the session points at a
 * team workspace this user can't set one up in, or the server is down):
 * offer a retry and a clean way out instead of a stuck form.
 */
function Unavailable({ onRetry }: { onRetry: () => void }) {
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);
  return (
    <div className="flex flex-col gap-(--auth-gap)">
      <AuthHeading title="We couldn’t load your agent" sub="Your workspace didn’t answer. Try again, or sign out and back in." />
      <Button type="button" arrow className="enter-rise mt-1 w-full" onClick={onRetry}>
        Try again
      </Button>
      <Button
        type="button"
        variant="ghost"
        loading={signingOut}
        loadingLabel="Signing out"
        className="enter-rise w-full"
        onClick={async () => {
          setSigningOut(true);
          await auth.signOut();
          await navigate({ to: "/sign-in", replace: true });
        }}
      >
        Sign out
      </Button>
    </div>
  );
}

// ── Step 1 · Name your agent ────────────────────────────────────────
function NameStep({ nameRef, onContinue }: { nameRef: RefObject<HTMLInputElement | null>; onContinue: () => void }) {
  const { name, avatar } = useOnboarding();
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      setError("Enter a name for your agent.");
      setAttempt((n) => n + 1);
      nameRef.current?.focus();
      return;
    }
    onContinue();
  }

  const selected = AVATARS.findIndex((a) => a.id === avatar);
  const roving = useRovingRadio(AVATARS.length, selected, (i) => updateOnboarding({ avatar: AVATARS[i]!.id }));

  return (
    <>
      <AuthHeading title="Name your agent" sub="It works only for you. You can rename it anytime." />
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-(--auth-gap)">
        <Field label="Name" error={error} errorKey={attempt} className="enter-rise">
          <Input
            ref={nameRef}
            name="agent-name"
            autoComplete="off"
            spellCheck={false}
            maxLength={NAME_MAX}
            value={name}
            onChange={(e) => {
              updateOnboarding({ name: e.target.value });
              if (error) setError(null);
            }}
          />
        </Field>
        <div className="enter-rise flex flex-col">
          <span id="ob-avatar-label" className="mb-2 text-[12.5px] leading-[18px] font-medium tracking-[0.01em] text-ink-secondary">
            Avatar
          </span>
          <div role="radiogroup" aria-labelledby="ob-avatar-label" className="flex gap-2.5" onKeyDown={roving.onKeyDown}>
            {AVATARS.map((option, i) => (
              <button
                key={option.id}
                ref={roving.ref(i)}
                type="button"
                role="radio"
                aria-checked={i === selected}
                aria-label={option.name}
                tabIndex={i === selected ? 0 : -1}
                className="ob-avatar outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                onClick={() => updateOnboarding({ avatar: option.id })}
              >
                <span style={{ "--o": option.moon } as CSSProperties} />
              </button>
            ))}
          </div>
        </div>
        <Button type="submit" arrow className="enter-rise mt-1 w-full">
          Continue
        </Button>
      </form>
    </>
  );
}

// ── Step 2 · Connect your apps ──────────────────────────────────────
function AppsStep({ agentId, onContinue }: { agentId: string | null; onContinue: () => void }) {
  const { name, apps } = useOnboarding();
  const [announce, setAnnounce] = useState("");

  async function connect(app: OnboardingApp) {
    if ((apps[app.toolkit] ?? "idle") !== "idle") return;
    if (!agentId) {
      toast.error("Your agent is still loading. Try again in a moment.", { id: "onboarding-connect" });
      return;
    }
    updateOnboarding((prev) => ({ apps: { ...prev.apps, [app.toolkit]: "busy" } }));
    try {
      const redirectUrl = await startComposioConnect(agentId, app.toolkit, `${window.location.origin}/welcome`);
      // The choices so far survive the OAuth round trip; the connection
      // itself is read back from Composio on return.
      saveOnboardingProgress();
      window.location.assign(redirectUrl);
    } catch {
      updateOnboarding((prev) => ({ apps: { ...prev.apps, [app.toolkit]: "idle" } }));
      toast.error(`We couldn’t connect ${app.label}. Try again.`, { id: "onboarding-connect" });
    }
  }

  // Announce connections that arrive (read back after the redirect).
  const doneKey = ONBOARDING_APPS.filter((a) => apps[a.toolkit] === "done")
    .map((a) => a.label)
    .join(", ");
  useEffect(() => {
    if (doneKey) setAnnounce(`${doneKey} connected`);
  }, [doneKey]);

  return (
    <>
      <AuthHeading title="Connect your apps" sub={`${displayName(name)} works inside the apps you connect. You can add more later.`} />
      <ul className="ob-apps enter-rise" aria-label="Apps">
        {ONBOARDING_APPS.map((app) => {
          const state = apps[app.toolkit] ?? "idle";
          return (
            <li key={app.toolkit} className="ob-app-row">
              <span className="ob-app-icon" aria-hidden>
                <app.Logo width={18} height={18} />
              </span>
              <span className="flex-1 text-[14.5px] text-ink">{app.label}</span>
              <button
                type="button"
                className="ob-connect outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                data-state={state}
                aria-label={state === "done" ? `${app.label} connected` : `Connect ${app.label}`}
                aria-disabled={state !== "idle" || undefined}
                aria-busy={state === "busy" || undefined}
                onClick={() => void connect(app)}
              >
                <span className="ob-connect-idle">Connect</span>
                <span className="ob-connect-busy" aria-hidden>
                  <SpinnerIcon />
                </span>
                <span className="ob-connect-done" aria-hidden>
                  ✓ Connected
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="sr-only" role="status">
        {announce}
      </p>
      <Button type="button" arrow className="enter-rise mt-1 w-full" onClick={onContinue}>
        Continue
      </Button>
    </>
  );
}

// ── Step 3 · How much can {name} do alone? ──────────────────────────
function AutonomyStep({ onLaunch }: { onLaunch: () => Promise<void> }) {
  const { name, policy } = useOnboarding();
  const [busy, setBusy] = useState(false);
  // A bfcache restore must not bring back a spinning Launch button.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => event.persisted && setBusy(false);
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);
  const selected = POLICIES.findIndex((p) => p.id === policy);
  const roving = useRovingRadio(POLICIES.length, selected, (i) => updateOnboarding({ policy: POLICIES[i]!.id }));
  const agent = displayName(name);

  async function onClick() {
    if (busy) return;
    setBusy(true);
    await onLaunch();
    setBusy(false);
  }

  return (
    <>
      <AuthHeading title={`How much can ${agent} do alone?`} sub="You can change this anytime in settings." />
      <div role="radiogroup" aria-label={`How much ${agent} can do alone`} className="enter-rise flex flex-col gap-2" onKeyDown={roving.onKeyDown}>
        {POLICIES.map((option, i) => (
          <button
            key={option.id}
            ref={roving.ref(i)}
            type="button"
            role="radio"
            aria-checked={i === selected}
            tabIndex={i === selected ? 0 : -1}
            className="ob-option outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            onClick={() => updateOnboarding({ policy: option.id })}
          >
            <b>
              {option.title}
              {"tag" in option ? <em className="ob-tag">{option.tag}</em> : null}
            </b>
            <span>{option.body}</span>
            <i className="ob-radio" aria-hidden />
          </button>
        ))}
      </div>
      <Button type="button" arrow loading={busy} loadingLabel={`Launching ${agent}`} className="enter-rise mt-1 w-full" onClick={onClick}>
        {`Launch ${agent}`}
      </Button>
    </>
  );
}

/**
 * Roving tabindex for a radiogroup of buttons: arrows, Home and End move the
 * selection, and focus follows it.
 */
function useRovingRadio(count: number, selected: number, select: (index: number) => void) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return {
    ref: (i: number) => (el: HTMLButtonElement | null) => {
      refs.current[i] = el;
    },
    onKeyDown(event: KeyboardEvent) {
      const from = Math.max(selected, 0);
      const next =
        event.key === "ArrowRight" || event.key === "ArrowDown"
          ? (from + 1) % count
          : event.key === "ArrowLeft" || event.key === "ArrowUp"
            ? (from - 1 + count) % count
            : event.key === "Home"
              ? 0
              : event.key === "End"
                ? count - 1
                : null;
      if (next === null) return;
      event.preventDefault();
      select(next);
      refs.current[next]?.focus();
    },
  };
}
