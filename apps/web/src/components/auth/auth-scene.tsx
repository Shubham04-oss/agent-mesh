import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { pickScene, type SceneSet } from "../../lib/scenes";

export interface AuthSceneProps {
  /** Which picture set to draw from (lib/scenes.ts). */
  set: SceneSet;
  /** Floating glass note, top right: Atlas (the pearl orb) and one line. */
  pill: { title: ReactNode; sub: ReactNode };
  headline: ReactNode;
  sub: ReactNode;
}

/**
 * The right side of the auth screens: a space picture, masked into the black
 * form side, with a dark veil at the bottom for the headline. Without
 * VITE_SCENE_BASE_URL the CSS starfield stands in. Hidden under 860px.
 */
export function AuthScene({ set, pill, headline, sub }: AuthSceneProps) {
  // Picked after mount: one picture per visit, and server and client agree
  // on the first render (the starfield), so hydration never mismatches.
  const [picture, setPicture] = useState<ReturnType<typeof pickScene>>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => setPicture(pickScene(set)), [set]);

  return (
    <aside className="absolute inset-y-0 right-0 left-(--auth-scene-inset) max-[860px]:hidden">
      <div className="auth-scene enter-scene">
        <div className="auth-scene__nebula" />
        <div className="auth-scene__stars" />
        {picture ? (
          <img
            src={picture.url}
            alt={picture.alt}
            decoding="async"
            onLoad={() => setLoaded(true)}
            className={cn(
              "absolute inset-0 size-full object-cover object-[center_58%] transition-opacity duration-700 ease-out",
              loaded ? "opacity-100" : "opacity-0",
            )}
          />
        ) : null}
        <div className="auth-scene__veil" />
      </div>

      <div
        className="surface-glass enter-rise absolute top-10 right-10 z-10 flex items-center gap-3 rounded-full py-2 ps-2 pe-5"
        style={{ "--d": "300ms" } as CSSProperties}
      >
        <span aria-hidden className="size-11 shrink-0 rounded-full bg-(image:--orb-atlas) shadow-orb" />
        <p className="flex flex-col text-[14px] leading-[1.35]">
          <b className="font-semibold text-ink-strong">{pill.title}</b>
          <span className="text-[13px] text-ink-secondary">{pill.sub}</span>
        </p>
      </div>

      <div
        className="enter-rise absolute right-14 bottom-12 z-10 flex max-w-[460px] flex-col items-end gap-1.5 text-end"
        style={{ "--d": "380ms" } as CSSProperties}
      >
        <p className="text-[32px] leading-[1.15] font-medium tracking-[-0.03em] text-balance text-ink-strong">{headline}</p>
        <p className="text-[15px] text-pretty text-ink-on-scene">{sub}</p>
      </div>
    </aside>
  );
}
