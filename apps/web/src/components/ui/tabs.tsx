import type { ReactNode } from "react";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { cn } from "../../lib/cn";

export interface TabsProps<T extends string> {
  value?: T;
  defaultValue?: T;
  onValueChange?: (value: T) => void;
  items: ReadonlyArray<{ value: T; label: ReactNode; panel?: ReactNode }>;
  "aria-label": string;
  className?: string;
}

/**
 * Segmented tabs with a sliding pill (transitions.dev tabs sliding). Base UI
 * measures the active tab into --active-tab-left / --active-tab-width; the
 * pill tweens between them. Arrow keys move between tabs (APG).
 */
export function Tabs<T extends string>({ value, defaultValue, onValueChange, items, className, ...aria }: TabsProps<T>) {
  return (
    <BaseTabs.Root
      value={value}
      defaultValue={defaultValue ?? items[0]?.value}
      onValueChange={(next) => onValueChange?.(next as T)}
      className={cn("flex flex-col gap-4", className)}
    >
      <BaseTabs.List
        {...aria}
        className="relative z-0 inline-flex w-fit items-center gap-[3px] rounded-full bg-ghost p-[3px] shadow-ghost"
      >
        {items.map((item) => (
          <BaseTabs.Tab
            key={item.value}
            value={item.value}
            className={cn(
              "relative z-10 h-[30px] rounded-full px-3 text-[13px] font-medium whitespace-nowrap text-ink-muted",
              "transition-colors duration-(--tabs-dur) ease-(--tabs-ease) hover:text-ink data-active:text-ink-inverse",
              "outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus",
            )}
          >
            {item.label}
          </BaseTabs.Tab>
        ))}
        <BaseTabs.Indicator
          className={cn(
            "absolute top-[3px] left-0 -z-10 h-[30px] w-(--active-tab-width) translate-x-(--active-tab-left) rounded-full bg-ink",
            "transition-[translate,width] duration-(--tabs-dur) ease-(--tabs-ease) motion-reduce:transition-none",
          )}
        />
      </BaseTabs.List>
      {items.map((item) =>
        item.panel ? (
          <BaseTabs.Panel key={item.value} value={item.value} className="outline-none focus-visible:outline-2 focus-visible:outline-focus">
            {item.panel}
          </BaseTabs.Panel>
        ) : null,
      )}
    </BaseTabs.Root>
  );
}
