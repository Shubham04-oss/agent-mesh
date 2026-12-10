import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

/**
 * Hairline divider with an optional centred label ("or with email").
 * The lines are decorative; the label reads as plain text.
 */
export function Divider({ children, className }: { children?: ReactNode; className?: string }) {
  if (!children) {
    return <hr className={cn("h-[0.5px] w-full border-0 bg-hairline", className)} />;
  }
  return (
    <div className={cn("flex items-center gap-3 text-[12.5px] leading-none text-ink-muted", className)}>
      <span aria-hidden className="h-[0.5px] flex-1 bg-hairline" />
      <span>{children}</span>
      <span aria-hidden className="h-[0.5px] flex-1 bg-hairline" />
    </div>
  );
}
