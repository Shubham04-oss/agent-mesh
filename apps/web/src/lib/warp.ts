import { useSyncExternalStore } from "react";
import type { SceneSet } from "./scenes";

/**
 * Light-speed arrival, shared across the route change (owner's motion spec).
 *
 *   launch   0ms   form side fades and blurs (400ms); the scene accelerates to
 *                  scale 1.7 with a 6px blur (1.3s, ease-in-expo); 64 streaks
 *                  fly from the scene's subject (900ms each, staggered
 *                  0–700ms); at 1150ms a hard cut to black, held until the
 *                  hand-off.
 *   handoff 1350ms the app is held invisible while the router swaps the auth
 *                  page for the workspace, so neither a resting auth page nor
 *                  an un-faded workspace can paint for a frame.
 *   arrive         the workspace arrives from scale 1.04 and a 10px blur
 *                  over 800ms. The auth page is already unmounted, so nothing
 *                  behind it can snap back while it fades in.
 *   idle   2300ms  the overlay unmounts.
 *
 * The overlay lives in __root.tsx so the navigation can't cut it off.
 * Reduced motion: no zoom, warp or flash; the workspace fades in over 300ms.
 */
export type WarpPhase = "idle" | "launch" | "dark" | "handoff" | "arrive";

export const WARP_DARK_MS = 1150;
export const WARP_NAVIGATE_MS = 1350;
export const WARP_ARRIVE_MS = 800;
const REDUCED_ARRIVE_MS = 300;

let phase: WarpPhase = "idle";
// The scene the jump leaves from: it sets the warp's origin and colours.
let scene: SceneSet = "sign-in";

/** Called by the auth frame whenever its scene changes. */
export function setWarpScene(next: SceneSet) {
  scene = next;
}

export function warpScene(): SceneSet {
  return scene;
}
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
      set("handoff");
      await navigate();
      // Let the workspace commit while still hidden, then start its arrival.
      await new Promise((r) => requestAnimationFrame(() => r(null)));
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
    // Same clock as the hand-off, so the black always leads it by 200ms.
    window.setTimeout(() => set("dark"), WARP_DARK_MS);
    window.setTimeout(() => void handOff(), WARP_NAVIGATE_MS);
  });
}
