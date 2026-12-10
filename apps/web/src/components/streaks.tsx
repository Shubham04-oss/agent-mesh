import { memo, type CSSProperties } from "react";
import { cn } from "../lib/cn";
import { sceneFocus, type SceneSet } from "../lib/scenes";

/**
 * 64 thin light streaks: the star burst between auth scenes and the
 * light-speed warp. They take their look from the scene being left
 * (motion.css › data-from): they start at that picture's subject, in its
 * colours (the galaxy's swirl, the ring's wide short rays, the eclipse's
 * long thin flares). Pre-rendered once with a seeded layout (no per-frame
 * JS); CSS keyframes move them on the compositor. Hidden under reduced motion.
 */
const COUNT = 64;

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const layout = (() => {
  const random = mulberry32(64);
  return Array.from({ length: COUNT }, (_, i) => ({
    angle: (i / COUNT) * 360 + random() * (360 / COUNT),
    width: 1 + random() * 1.4, // 1–2.4px
    length: 40 + random() * 140, // 40–180px
    opacity: 0.55 + random() * 0.45,
    order: random(), // 0–1, scaled to the stagger window per variant
  }));
})();

export interface StreaksProps {
  variant: "burst" | "warp";
  /** The scene being left: sets the origin and the colours. */
  from: SceneSet;
  /**
   * Where the scene area starts inside this box: 0 inside the scene panel,
   * the panel's inset for a full-screen overlay.
   */
  sceneLeft?: string;
  className?: string;
}

export const Streaks = memo(function Streaks({ variant, from, sceneLeft = "0px", className }: StreaksProps) {
  return (
    <div aria-hidden className={cn("streaks pointer-events-none overflow-hidden", `streaks--${variant}`, className)} style={originStyle(from, sceneLeft)} data-from={sceneFocus[from].from}>
      {layout.map((streak, i) => (
        <span
          key={i}
          className="streak"
          style={
            {
              "--angle": `${streak.angle}deg`,
              "--w": `${streak.width}px`,
              "--h": `${streak.length}px`,
              "--o": streak.opacity,
              "--order": streak.order,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
});

/** The origin vars for a scene: --cx / --cy, read by the streaks and the flash. */
export function originStyle(from: SceneSet, sceneLeft = "0px"): CSSProperties {
  const focus = sceneFocus[from];
  return { "--scene-left": sceneLeft, "--fx": focus.x, "--fy": `${focus.y * 100}%` } as CSSProperties;
}
