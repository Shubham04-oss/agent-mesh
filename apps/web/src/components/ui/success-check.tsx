import { useEffect, useRef } from "react";
import { cn } from "../../lib/cn";

/**
 * Success moment (transitions.dev success check): fade + rotate + bob + path
 * draw. Mount it when the action has succeeded; it plays once.
 */
export function SuccessCheck({ className, label = "Done" }: { className?: string; label?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    // Flip on the next frame so the keyframes start from the "out" state.
    const frame = requestAnimationFrame(() => ref.current?.setAttribute("data-state", "in"));
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <span role="img" aria-label={label} className={cn("inline-grid place-items-center", className)}>
      <span ref={ref} className="t-success-check" data-state="out">
        <svg width="44" height="44" viewBox="0 0 44 44" fill="none" aria-hidden>
          <circle cx="22" cy="22" r="21.25" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1.5" />
          <path d="M14.5 22.5l5 5 10-11" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    </span>
  );
}
