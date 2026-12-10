import { useEffect, useState, type CSSProperties } from "react";
import { cn } from "../../lib/cn";
import { pickScene, sceneCopy, sceneFocus, type PickedScene, type SceneSet } from "../../lib/scenes";
import { Streaks } from "../streaks";
import { OrbitScene } from "../onboarding/orbit-scene";

export interface SceneLayerState {
  id: number;
  set: SceneSet;
  /** idle: first page (staged entrance); enter / leave: a scene transition. */
  phase: "idle" | "enter" | "leave";
  /** For an entering layer: the scene it replaced (the burst's look). */
  from?: SceneSet;
}

/**
 * The right side of the auth screens. Scenes are stacked layers so the old
 * one can recede while the new one arrives (motion.css › Scene transitions),
 * with a short star burst from the old picture's subject between them. `accelerate` runs
 * the light-speed zoom. Hidden under 860px.
 */
export function SceneStage({ layers, accelerate }: { layers: SceneLayerState[]; accelerate: boolean }) {
  const top = layers[layers.length - 1];
  return (
    <aside className="absolute inset-y-0 right-0 left-(--auth-scene-inset) max-[860px]:hidden">
      <div className={cn("auth-scene", accelerate && "warp-scene-accelerate")}>
        {layers.map((layer) => (
          <SceneLayer key={layer.id} layer={layer} />
        ))}
        {/* The burst takes its look from the scene being left. */}
        {top && top.phase === "enter" && top.from ? <Streaks key={top.id} variant="burst" from={top.from} /> : null}
      </div>
    </aside>
  );
}

function SceneLayer({ layer }: { layer: SceneLayerState }) {
  if (layer.set === "welcome") {
    return (
      <div className="scene-layer" data-phase={layer.phase} data-from="welcome" aria-hidden={layer.phase === "leave" || undefined}>
        <OrbitScene />
      </div>
    );
  }
  return <PictureLayer layer={layer} set={layer.set} />;
}

function PictureLayer({ layer, set }: { layer: SceneLayerState; set: Exclude<SceneSet, "welcome"> }) {
  // Picked after mount so server and client agree on the first render (the
  // starfield). The pick is remembered per visit, so a picture preloaded on
  // hover is the one that shows.
  const [picture, setPicture] = useState<PickedScene | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => setPicture(pickScene(set)), [set]);
  const copy = sceneCopy[set];
  const leaving = layer.phase === "leave";
  const focus = sceneFocus[layer.set];
  // Each scene turns, grows and shrinks about its own subject.
  const origin = { "--fo": `${focus.x * 100}% ${focus.y * 100}%` } as CSSProperties;

  return (
    <div
      className={cn("scene-layer", layer.phase === "idle" && "enter-scene")}
      data-phase={layer.phase}
      data-from={focus.from}
      style={origin}
      aria-hidden={leaving || undefined}
    >
      <div className="auth-scene__space">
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

      <div className="scene-copy">
        <div
          className="surface-glass enter-rise absolute top-10 right-10 z-10 flex items-center gap-3 rounded-full py-2 ps-2 pe-5"
          style={{ "--d": "300ms" } as CSSProperties}
        >
          <span aria-hidden className="size-11 shrink-0 rounded-full bg-(image:--orb-atlas) shadow-orb" />
          <p className="flex flex-col text-[14px] leading-[1.35]">
            <b className="font-semibold text-ink-strong">{copy.pill.title}</b>
            <span className="text-[13px] text-ink-secondary">
              {copy.pill.attention ? <span className="text-attention">{copy.pill.attention} </span> : null}
              {copy.pill.sub}
            </span>
          </p>
        </div>

        <div
          className="enter-rise absolute right-14 bottom-12 z-10 flex max-w-[460px] flex-col items-end gap-1.5 text-end"
          style={{ "--d": "380ms" } as CSSProperties}
        >
          <p className="text-[32px] leading-[1.15] font-medium tracking-[-0.03em] text-balance text-ink-strong">{copy.headline}</p>
          <p className="text-[15px] text-pretty text-ink-on-scene">{copy.sub}</p>
        </div>
      </div>
    </div>
  );
}
