import type { ReactNode } from "react";
import type { CSSProperties } from "react";
import { avatarOf, onboardingState } from "../lib/onboarding";
import { sceneFocus } from "../lib/scenes";
import { useWarpPhase, warpScene } from "../lib/warp";
import { Streaks, originStyle } from "./streaks";

/**
 * Full-screen light-speed warp, mounted in __root.tsx so it keeps playing
 * while the router moves from the auth pages to the workspace. The streaks
 * start at the current scene's subject, in its colours (the scene panel
 * starts at --auth-scene-inset). At 1150ms it cuts to black and holds the
 * black through the hand-off; it unmounts as the workspace starts to arrive.
 * Under reduced motion the streaks are hidden but the cut to black stays.
 */
export function WarpOverlay() {
  const phase = useWarpPhase();
  if (phase !== "launch" && phase !== "dark" && phase !== "handoff") return null;
  const from = warpScene();
  return (
    <div
      aria-hidden
      className="warp-origin pointer-events-none fixed inset-0 z-[100]"
      style={{ ...originStyle(from, "var(--auth-scene-inset)"), ...moonTints(from) }}
      data-from={sceneFocus[from].from}
    >
      <Streaks variant="warp" from={from} sceneLeft="var(--auth-scene-inset)" />
      <div className="warp-dark" data-on={phase !== "launch"} />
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

/** Launching from onboarding: the streaks take the agent's moon colours. */
function moonTints(from: string): CSSProperties {
  if (from !== "welcome") return {};
  const avatar = avatarOf(onboardingState().avatar);
  return { "--t1": avatar.tint, "--t2": `${avatar.moon}cc` } as CSSProperties;
}
