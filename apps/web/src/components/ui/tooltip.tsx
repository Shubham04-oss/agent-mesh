import type { ReactElement, ReactNode } from "react";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { cn } from "../../lib/cn";

/** Wrap the app once so neighbouring tooltips open instantly after the first. */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <BaseTooltip.Provider delay={500} closeDelay={0}>
      {children}
    </BaseTooltip.Provider>
  );
}

export interface TooltipProps {
  /** Supplementary text only: never the sole home of information. */
  content: ReactNode;
  /** The trigger. Must be focusable (a Button) so keyboard users get it too. */
  children: ReactElement;
  side?: "top" | "bottom" | "left" | "right";
}

/**
 * Tooltip (transitions.dev tooltip): fades + scales in from 0.98 at its
 * trigger side after the hover delay, leaves almost instantly. Base UI marks
 * group moves `data-instant`, which skip the animation.
 */
export function Tooltip({ content, children, side = "top" }: TooltipProps) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={8}>
          <BaseTooltip.Popup
            className={cn(
              "surface-glass rounded-[10px] px-2.5 py-1.5 text-[12.5px] font-medium text-ink",
              "origin-(--transform-origin) transition-[opacity,scale] duration-(--tt-in-dur) ease-(--tt-in-ease)",
              "data-ending-style:duration-(--tt-out-dur) data-ending-style:opacity-0",
              "data-starting-style:opacity-0 motion-safe:data-starting-style:scale-(--tt-scale)",
              "data-instant:transition-none",
            )}
          >
            {content}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
