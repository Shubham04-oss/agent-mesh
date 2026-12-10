import type { ReactNode } from "react";
import { useWarpPhase } from "../lib/warp";
import { Streaks } from "./streaks";

/**
 * Full-screen light-speed warp, mounted in __root.tsx so it keeps playing
 * while the router moves from the auth pages to the workspace. Streaks fly
 * from the screen centre; one soft flash peaks at ~1150ms. Nothing renders
 * while idle, and under reduced motion the CSS hides it.
 */
export function WarpOverlay() {
  const phase = useWarpPhase();
  if (phase === "idle") return null;
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-[100]">
      <Streaks variant="warp" />
      <div className="warp-flash" />
    </div>
  );
}

/** Wraps the routed app so the workspace can arrive out of the warp. */
export function AppArrival({ children }: { children: ReactNode }) {
  const phase = useWarpPhase();
  return (
    <div className="app-root isolate" data-arrive={phase === "arrive" ? "true" : phase === "handoff" ? "hold" : undefined}>
      {children}
    </div>
  );
}
