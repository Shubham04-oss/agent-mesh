import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { cn } from "../../lib/cn";
import { AuthScene, type AuthSceneProps } from "./auth-scene";
import { OryxaLogo } from "./logo";

/** Inline style that sets an entrance delay for `.enter-rise` / `.enter-fade`. */
export function delay(ms: number): CSSProperties {
  return { "--d": `${ms}ms` } as CSSProperties;
}

/**
 * Pure-black auth page (owner's design): the form side is 640px with the
 * logo on top, a 400px column centred in the middle and a quiet footer; a
 * faint glow sits at its top. The scene fills the right from 460px in and
 * is masked into the black. Under 860px the scene is hidden and the side
 * padding drops to 24px.
 */
export function AuthShell({ scene, children }: { scene: AuthSceneProps; children: ReactNode }) {
  return (
    <div className="relative isolate flex min-h-dvh overflow-hidden bg-shell text-ink">
      <AuthScene {...scene} />
      <div
        className={cn(
          "relative z-10 flex min-h-dvh w-(--auth-side) max-w-full flex-col gap-8",
          "px-14 pt-8 pb-7 max-[860px]:px-6 max-[860px]:pt-[max(24px,env(safe-area-inset-top))] max-[860px]:pb-[max(24px,env(safe-area-inset-bottom))]",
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
        <main className="relative mx-auto my-auto w-(--auth-column) max-w-full">{children}</main>
        <footer className="relative text-[12.5px] text-ink-muted">© 2026 oryxa</footer>
      </div>
    </div>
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
