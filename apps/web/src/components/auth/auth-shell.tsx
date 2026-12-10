import type { CSSProperties, ReactNode } from "react";
import { AuthScene, type AuthSceneProps } from "./auth-scene";
import { OryxaLogo } from "./logo";

/**
 * Pure-black auth page: form column on the left (400px, 18px rhythm, faint
 * glow at the top), the scene full-bleed on the right. On phones the scene
 * is a short band and the form fills the width.
 */
export function AuthShell({ scene, children }: { scene: AuthSceneProps; children: ReactNode }) {
  return (
    <div className="relative isolate min-h-dvh overflow-hidden bg-shell">
      <AuthScene {...scene} />
      <div
        aria-hidden
        className="auth-glow pointer-events-none absolute top-[-220px] left-1/2 h-[520px] w-[760px] -translate-x-1/2 lg:left-[22%]"
      />
      <main
        className={[
          "relative flex min-h-dvh flex-col",
          "px-5 pt-[max(56px,calc(env(safe-area-inset-top)+40px))] pb-[max(32px,env(safe-area-inset-bottom))]",
          "sm:px-8 lg:w-[46%] lg:min-w-[520px] lg:items-center lg:justify-center lg:px-12 lg:py-16",
        ].join(" ")}
      >
        <div className="mx-auto flex w-full max-w-(--auth-column) flex-col gap-(--auth-gap)">
          <OryxaLogo className="auth-enter mb-6 lg:mb-10" />
          {children}
        </div>
      </main>
    </div>
  );
}

/** H1 + sub for an auth step. */
export function AuthHeading({ title, sub, enter = true }: { title: ReactNode; sub: ReactNode; enter?: boolean }) {
  return (
    <header className={enter ? "auth-enter mb-2 flex flex-col gap-2.5" : "mb-2 flex flex-col gap-2.5"} style={{ "--i": 1 } as CSSProperties}>
      <h1 className="text-[32px] leading-[1.1] sm:text-[36px] font-medium tracking-[-0.035em] text-balance text-ink">{title}</h1>
      <p className="text-[15.5px] leading-normal text-pretty text-ink-secondary">{sub}</p>
    </header>
  );
}
