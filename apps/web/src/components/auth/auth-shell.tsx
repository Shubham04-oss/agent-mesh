import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { cn } from "../../lib/cn";
import { preloadScene, sceneForPath, type SceneSet } from "../../lib/scenes";
import { setWarpScene, useWarpPhase } from "../../lib/warp";
import { SceneStage, type SceneLayerState } from "./auth-scene";
import { OryxaLogo } from "./logo";

/** Inline style that sets an entrance delay for `.enter-rise` / `.enter-fade`. */
export function delay(ms: number): CSSProperties {
  return { "--d": `${ms}ms` } as CSSProperties;
}

/**
 * The pure-black auth frame (owner's design), rendered once by the `_auth`
 * layout route so it survives moves between sign in, sign up and the code
 * flow:
 * - the form side is 640px: logo on top, a 400px column in the middle, a
 *   quiet footer, and a faint glow at the top
 * - the scene fills the right from 460px in, masked into the black; it is
 *   hidden under 860px, where the side padding drops to 24px
 * - moving to a page with another scene plays the scene transition and the
 *   incoming form waits for it (motion.css › Scene transitions)
 * - during the light-speed warp the form fades out and the scene accelerates
 */
export function AuthFrame({ pathname, children }: { pathname: string; children: ReactNode }) {
  // Leaving the auth pages (the warp's hand-off) keeps the current scene, so
  // the frame never starts a transition on its way out.
  const lastSet = useRef<SceneSet>(sceneForPath(pathname) ?? "sign-in");
  const set = sceneForPath(pathname) ?? lastSet.current;
  lastSet.current = set;
  const warp = useWarpPhase();
  // The light-speed jump leaves from the scene on screen.
  useEffect(() => setWarpScene(set), [set]);
  const [layers, setLayers] = useState<SceneLayerState[]>(() => [{ id: 0, set, phase: "idle" }]);

  // A new scene: the current one recedes, the new one arrives on top.
  useEffect(() => {
    setLayers((prev) => {
      const top = prev[prev.length - 1]!;
      if (top.set === set) return prev;
      return [
        ...prev.filter((layer) => layer.phase !== "leave").map((layer) => ({ ...layer, phase: "leave" as const })),
        { id: top.id + 1, set, phase: "enter", from: top.set },
      ];
    });
  }, [set]);

  // Drop receded layers once their 700ms exit is done.
  useEffect(() => {
    if (!layers.some((layer) => layer.phase === "leave")) return;
    const timer = window.setTimeout(() => setLayers((prev) => prev.filter((layer) => layer.phase !== "leave")), 750);
    return () => window.clearTimeout(timer);
  }, [layers]);

  const transitions = layers[layers.length - 1]!.id;

  return (
    <div className="relative isolate flex min-h-dvh overflow-hidden bg-shell text-ink" data-transitioned={transitions > 0}>
      <SceneStage layers={layers} accelerate={(warp === "launch" || warp === "dark" || warp === "handoff") && set !== "welcome"} />
      <div
        className={cn(
          "relative z-10 flex min-h-dvh w-(--auth-side) max-w-full flex-col gap-8",
          "px-14 pt-8 pb-7 max-[860px]:px-6 max-[860px]:pt-[max(24px,env(safe-area-inset-top))] max-[860px]:pb-[max(24px,env(safe-area-inset-bottom))]",
          warp !== "idle" && "warp-form-out",
        )}
      >
        <span aria-hidden className="auth-glow pointer-events-none absolute -top-[180px] -right-[60px] -left-[60px] h-[360px]" />
        <div className="relative">
          <Link
            to="/"
            aria-label="oryxa home"
            className="flex h-7 w-fit items-center rounded-[6px] outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus"
          >
            <OryxaLogo />
          </Link>
        </div>
        <main
          className={cn(
            "relative mx-auto my-auto w-(--auth-column) max-w-full",
            // Every auth step starts where the sign-in form sits (top-aligned,
            // as in the design), so short steps don't drop lower and long ones
            // don't ride up. 698px = the sign-in form (527) + the frame's
            // logo, footer and padding (171): sign-in stays exactly centred.
            set !== "welcome" && "min-[861px]:mt-[max(0px,calc((100dvh-698px)/2))] min-[861px]:mb-auto",
          )}
        >
          {/* Keyed by scene transition: the incoming page waits, then slides in. */}
          <div key={transitions} className={transitions > 0 ? "form-arrive" : undefined}>
            {children}
          </div>
        </main>
        {set === "welcome" ? null : (
          <footer className="relative flex items-center gap-4 text-[12.5px] text-ink-muted">
            <span>© 2026 oryxa</span>
            <Link to={"/privacy" as never} className={footerLinkClass}>
              Privacy
            </Link>
            <Link to={"/terms" as never} className={footerLinkClass}>
              Terms
            </Link>
          </footer>
        )}
      </div>
    </div>
  );
}

const footerLinkClass =
  "rounded-[4px] outline-none hover:text-ink-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

/** A link to another auth page that warms that page's scene picture on hover and focus. */
export function AuthLink({
  to,
  className,
  onNavigate,
  children,
}: {
  to: "/sign-in" | "/sign-up" | "/sign-in/code" | "/forgot-password";
  className?: string;
  /** Runs on click, before the route changes. */
  onNavigate?: () => void;
  children: ReactNode;
}) {
  const warm = () => {
    const set = sceneForPath(to);
    if (set) preloadScene(set);
  };
  return (
    <Link to={to} className={className} onMouseEnter={warm} onFocus={warm} onTouchStart={warm} onClick={onNavigate}>
      {children}
    </Link>
  );
}

/**
 * The steps of a flow (form → success, or email → code → success) stacked
 * in one grid cell (motion.css › Steps). The active step is shown; the rest
 * fade toward their side and become hidden and inert. When the step changes
 * (not on first render), focus moves to `focusRef` if the step gave one, or
 * else to the new step's h1.
 */
export function Steps<K extends string>({
  active,
  order,
  children,
  focusTarget,
}: {
  active: K;
  order: readonly K[];
  children: (key: K) => ReactNode;
  /** Element to focus on entering a step, instead of its h1. */
  focusTarget?: (key: K) => HTMLElement | null | undefined;
}) {
  const refs = useRef(new Map<K, HTMLElement>());
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const section = refs.current.get(active);
    const target = focusTarget?.(active) ?? section?.querySelector<HTMLElement>("h1");
    target?.focus({ preventScroll: true });
    // focusTarget is read at change time only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  const index = order.indexOf(active);
  return (
    <div className="steps">
      {order.map((key, i) => (
        <section
          key={key}
          ref={(el) => {
            if (el) refs.current.set(key, el);
          }}
          className="step flex flex-col gap-(--auth-gap)"
          data-active={key === active}
          data-side={i < index ? "before" : i > index ? "after" : "none"}
          inert={key !== active}
          aria-hidden={key !== active || undefined}
        >
          {children(key)}
        </section>
      ))}
    </div>
  );
}

/** H1 + sub for an auth step. The h1 takes focus when its step appears. */
export function AuthHeading({ title, sub, enter = true, subId }: { title: ReactNode; sub: ReactNode; enter?: boolean; subId?: string }) {
  return (
    <header className="mb-2.5 flex flex-col gap-2.5">
      <h1
        tabIndex={-1}
        className={cn(
          "text-[36px] leading-[1.1] font-medium tracking-[-0.035em] text-balance text-ink-strong outline-none max-[860px]:text-[32px]",
          enter && "enter-rise",
        )}
      >
        {title}
      </h1>
      <p id={subId} className={cn("text-[15.5px] leading-normal text-pretty text-ink-secondary", enter && "enter-rise")}>
        {sub}
      </p>
    </header>
  );
}
