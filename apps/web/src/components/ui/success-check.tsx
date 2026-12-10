import { useEffect, useRef } from "react";
import { cn } from "../../lib/cn";

/**
 * Success moment (transitions.dev success check): a 56px green circle whose
 * check fades in, rotates 80° → 0 out of a 10px blur, bobs up 40px and draws
 * its stroke over 500ms after 80ms. Mount it when the action has succeeded.
 */
export function SuccessCheck({ className }: { className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    // Flip on the next frame so the keyframes start from the "out" state.
    const frame = requestAnimationFrame(() => ref.current?.setAttribute("data-state", "in"));
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <span
      ref={ref}
      aria-hidden
      data-state="out"
      className={cn(
        "t-success-check grid size-14 place-items-center rounded-full bg-live/10 shadow-[inset_0_0_0_0.5px_#6fd0a04d] text-live",
        className,
      )}
    >
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 12.5 9.5 17 19 7" />
      </svg>
    </span>
  );
}
