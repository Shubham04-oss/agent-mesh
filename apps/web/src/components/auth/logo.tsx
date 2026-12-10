import { cn } from "../../lib/cn";

/** The oryxa mark: a ring with a gold square sitting in its lower-right gap. */
export function OryxaMark({ className }: { className?: string }) {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden focusable={false} className={className}>
      {/* 300° arc of r=8 around (11,11), open between 15° and 75° */}
      <path d="M18.73 13.07A8 8 0 1 0 13.07 18.73" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
      {/* the brand gold is part of the mark, not the "needs you" accent */}
      <rect x="14.46" y="14.46" width="4.4" height="4.4" rx="0.9" fill="#d98e62" />
    </svg>
  );
}

export function OryxaLogo({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center gap-2 text-ink", className)}>
      <OryxaMark />
      <span className="text-[18px] leading-none font-bold tracking-[-0.03em]">oryxa</span>
    </div>
  );
}
