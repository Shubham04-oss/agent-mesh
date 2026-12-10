import type { CSSProperties, ReactNode } from "react";
import { cn } from "../../lib/cn";

export interface AuthSceneProps {
  /** Glass pill, top right: a live line from the crew. */
  pill: { lead: ReactNode; rest: ReactNode; tone: "attention" | "live" };
  headline: ReactNode;
  sub: ReactNode;
  /**
   * Painted plate to show instead of the CSS sky, e.g. "/scenes/starry.webp".
   * This is the slot for the owner's starry / sky-nebula plates.
   */
  art?: string;
}

/**
 * The right side of the auth screens: a deep starfield with a faint
 * violet/umber haze, masked into the black form side. Below `lg` it becomes
 * a short band above the form and the pill and headline are dropped.
 */
export function AuthScene({ pill, headline, sub, art }: AuthSceneProps) {
  return (
    <aside className="pointer-events-none absolute inset-x-0 top-0 h-[168px] lg:inset-y-0 lg:right-0 lg:left-auto lg:h-auto lg:w-[60%]">
      <div className="auth-scene" style={art ? ({ "--scene-art": `url("${art}")` } as CSSProperties) : undefined}>
        <div className="auth-scene__nebula" />
        <div className="auth-scene__stars" />
        <div className="auth-scene__art" data-slot="scene-art" />
        <div className="auth-scene__veil" />
      </div>

      <div className="absolute top-6 right-6 hidden lg:block xl:top-8 xl:right-8">
        <p className="surface-glass flex items-center gap-2.5 rounded-full py-2 ps-3 pe-4 text-[13px] leading-none text-ink-secondary">
          <span
            aria-hidden
            className={cn("size-1.5 rounded-full", pill.tone === "attention" ? "bg-attention" : "bg-live")}
          />
          <span className="font-medium text-ink">{pill.lead}</span>
          <span aria-hidden className="text-ink-muted">·</span>
          <span className={pill.tone === "attention" ? "text-attention" : undefined}>{pill.rest}</span>
        </p>
      </div>

      <div className="absolute right-10 bottom-12 hidden max-w-[440px] text-right lg:block xl:right-14 xl:bottom-14">
        <p className="text-[32px] leading-[1.12] font-medium tracking-[-0.035em] text-balance text-ink">{headline}</p>
        <p className="mt-3 text-[15.5px] leading-normal text-pretty text-ink-secondary">{sub}</p>
      </div>
    </aside>
  );
}
