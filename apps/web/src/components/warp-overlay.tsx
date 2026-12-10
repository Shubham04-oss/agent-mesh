import type { ReactNode } from "react";
import { sceneFocus } from "../lib/scenes";
import { useWarpPhase, warpScene } from "../lib/warp";
import { Streaks, originStyle } from "./streaks";

/**
 * Full-screen light-speed warp, mounted in __root.tsx so it keeps playing
 * while the router moves from the auth pages to the workspace. The streaks
 * and the one soft flash start at the current scene's subject, in its
 * colours (the scene panel starts at --auth-scene-inset). Nothing renders
 * while idle, and under reduced motion the CSS hides it.
 */
export function WarpOverlay() {
  const phase = useWarpPhase();
  if (phase === "idle") return null;
  const from = warpScene();
  return (
    <div
      aria-hidden
      className="warp-origin pointer-events-none fixed inset-0 z-[100]"
      style={originStyle(from, "var(--auth-scene-inset)")}
      data-from={sceneFocus[from].from}
    >
      <Streaks variant="warp" from={from} sceneLeft="var(--auth-scene-inset)" />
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
