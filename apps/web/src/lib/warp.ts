import { useSyncExternalStore } from "react";

/**
 * Light-speed arrival, shared across the route change (owner's motion spec).
 *
 *   launch   0ms   form side fades and blurs (400ms); the scene accelerates to
 *                  scale 1.7 with a 6px blur (1.3s, ease-in-expo); 64 streaks
 *                  fly from the screen centre (900ms each, staggered 0–700ms);
 *                  one soft flash peaks at ~1150ms.
 *   arrive 1350ms  the router has moved to the workspace; it arrives from
 *                  scale 1.04 and a 10px blur over 800ms.
 *   idle   2300ms  the overlay unmounts.
 *
 * The overlay lives in __root.tsx so the navigation can't cut it off.
 * Reduced motion: no zoom, warp or flash; the workspace fades in over 300ms.
 */
export type WarpPhase = "idle" | "launch" | "arrive";

export const WARP_NAVIGATE_MS = 1350;
export const WARP_ARRIVE_MS = 800;
const REDUCED_ARRIVE_MS = 300;

let phase: WarpPhase = "idle";
const listeners = new Set<() => void>();

function set(next: WarpPhase) {
  phase = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWarpPhase(): WarpPhase {
  return useSyncExternalStore(subscribe, () => phase, () => "idle");
}

export function warpPhase(): WarpPhase {
  return phase;
}

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Plays the warp, calls `navigate` at the hand-off, then lets the workspace
 * arrive. Resolves when the arrival has finished.
 */
export function launchWarp(navigate: () => void | Promise<void>): Promise<void> {
  if (phase !== "idle") return Promise.resolve();
  const reduced = prefersReducedMotion();
  return new Promise((resolve) => {
    const handOff = async () => {
      await navigate();
      set("arrive");
      window.setTimeout(() => {
        set("idle");
        resolve();
      }, reduced ? REDUCED_ARRIVE_MS : WARP_ARRIVE_MS);
    };
    if (reduced) {
      void handOff();
      return;
    }
    set("launch");
    window.setTimeout(() => void handOff(), WARP_NAVIGATE_MS);
  });
}
