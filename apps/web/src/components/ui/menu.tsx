import type { ReactElement, ReactNode } from "react";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { cn } from "../../lib/cn";

export interface MenuItem {
  label: ReactNode;
  onSelect?: () => void;
  icon?: ReactNode;
  disabled?: boolean;
  /** Destructive items read in the danger colour, never gold. */
  destructive?: boolean;
}

export interface MenuProps {
  /** The trigger, usually a Button. */
  trigger: ReactElement;
  items: ReadonlyArray<MenuItem | "separator">;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom";
}

/**
 * Dropdown menu (Base UI Menu + transitions.dev menu dropdown). Grows from
 * its trigger via --transform-origin: in from 0.97 over 250ms, out to 0.99
 * over 150ms. Arrow keys, typeahead, Escape and focus return come from Base UI.
 */
export function Menu({ trigger, items, align = "start", side = "bottom" }: MenuProps) {
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner side={side} align={align} sideOffset={8} className="outline-none">
          <BaseMenu.Popup
            className={cn(
              "surface-glass min-w-[200px] rounded-surface p-[7px] text-ink outline-none",
              "max-h-(--available-height) overflow-y-auto overscroll-contain",
              "origin-(--transform-origin) transition-[opacity,scale] duration-(--dropdown-open-dur) ease-(--dropdown-ease)",
              "data-starting-style:opacity-0 motion-safe:data-starting-style:scale-(--dropdown-pre-scale)",
              "data-ending-style:opacity-0 data-ending-style:duration-(--dropdown-close-dur) motion-safe:data-ending-style:scale-(--dropdown-closing-scale)",
            )}
          >
            {items.map((item, index) =>
              item === "separator" ? (
                <BaseMenu.Separator key={`sep-${index}`} className="mx-2 my-[5px] h-[0.5px] bg-hairline" />
              ) : (
                <BaseMenu.Item
                  key={index}
                  disabled={item.disabled}
                  onClick={item.onSelect}
                  className={cn(
                    "flex h-9 cursor-default items-center gap-2.5 rounded-item px-2.5 text-[14px] select-none outline-none",
                    "data-highlighted:bg-ghost-hover data-disabled:opacity-50",
                    item.destructive ? "text-danger" : "text-ink",
                  )}
                >
                  {item.icon ? <span aria-hidden className="text-ink-muted">{item.icon}</span> : null}
                  {item.label}
                </BaseMenu.Item>
              ),
            )}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}
