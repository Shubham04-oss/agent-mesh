import { useId } from "react";
import { cn } from "../../lib/cn";

/**
 * The oryxa mark (from the design system's oryxa-mark-night.svg): a ring
 * with a gold square in its lower-right gap. The ring takes currentColor.
 */
export function OryxaMark({ size = 22, className }: { size?: number; className?: string }) {
  const maskId = `oryxa-mark${useId().replace(/:/g, "")}`;
  return (
    <svg width={size} height={size} viewBox="4.1 10.3 125 125" aria-hidden focusable={false} className={className}>
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="140" height="150">
          <rect width="140" height="150" fill="#fff" />
          <circle cx="103.56" cy="103.81" r="31" fill="#000" />
        </mask>
      </defs>
      <circle cx="66.6" cy="72.8" r="48.25" fill="none" stroke="currentColor" strokeWidth="28.5" mask={`url(#${maskId})`} />
      {/* brand gold: part of the mark, not the "needs you" accent */}
      <rect x="87.31" y="87.56" width="32.5" height="32.5" fill="#d98e62" />
    </svg>
  );
}

export function OryxaLogo({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2.5 text-ink", className)}>
      <OryxaMark />
      <span className="text-[18px] leading-none font-bold tracking-[-0.03em]">oryxa</span>
    </span>
  );
}
