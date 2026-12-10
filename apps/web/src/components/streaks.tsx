import { memo, type CSSProperties } from "react";
import { cn } from "../lib/cn";

/**
 * 64 thin light streaks radiating from the centre of their box: the star
 * burst between auth scenes and the light-speed warp. Pre-rendered once with
 * a seeded layout (no per-frame JS); CSS keyframes move them on the
 * compositor (transform + opacity only). Hidden under reduced motion.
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
    order: random(), // 0–1, scaled to the stagger window per variant
  }));
})();

export const Streaks = memo(function Streaks({ variant, className }: { variant: "burst" | "warp"; className?: string }) {
  return (
    <div aria-hidden className={cn("streaks pointer-events-none overflow-hidden", `streaks--${variant}`, className)}>
      {layout.map((streak, i) => (
        <span
          key={i}
          className="streak"
          style={
            {
              "--angle": `${streak.angle}deg`,
              "--w": `${streak.width}px`,
              "--h": `${streak.length}px`,
              "--order": streak.order,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
});
