import type { CSSProperties, ReactNode } from "react";
import { cn } from "../../lib/cn";

/**
 * Hairline divider with an optional centred label ("or with email").
 * The lines are decorative; the label reads as plain text.
 */
export function Divider({ children, className, style }: { children?: ReactNode; className?: string; style?: CSSProperties }) {
  if (!children) {
    return <hr className={cn("h-[0.5px] w-full border-0 bg-divider", className)} style={style} />;
  }
  return (
    <div className={cn("flex items-center gap-3 text-[12px] leading-none text-ink-muted", className)} style={style}>
      <span aria-hidden className="h-[0.5px] flex-1 bg-divider" />
      <span>{children}</span>
      <span aria-hidden className="h-[0.5px] flex-1 bg-divider" />
    </div>
  );
}
