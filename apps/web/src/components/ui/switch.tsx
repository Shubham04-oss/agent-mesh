import { useState, type ReactNode } from "react";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { cn } from "../../lib/cn";

export interface SwitchProps {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  /** Visible label; the whole row is the hit target. */
  label: ReactNode;
  description?: ReactNode;
  className?: string;
}

/**
 * On/off switch (Base UI Switch + transitions.dev toggle). The thumb travels
 * with a small overshoot; `.is-init` is added on first interaction so no
 * switch bounces on page load. Reduced motion: the thumb moves without the
 * keyframes (motion.css).
 */
export function Switch({ checked, defaultChecked, onCheckedChange, disabled, label, description, className }: SwitchProps) {
  const [touched, setTouched] = useState(false);
  return (
    <label className={cn("flex cursor-pointer items-center justify-between gap-4 has-disabled:cursor-not-allowed has-disabled:opacity-50", className)}>
      <span className="flex flex-col gap-0.5">
        <span className="text-[14px] font-medium text-ink">{label}</span>
        {description ? <span className="text-[12.5px] text-ink-muted">{description}</span> : null}
      </span>
      <BaseSwitch.Root
        checked={checked}
        defaultChecked={defaultChecked}
        disabled={disabled}
        onCheckedChange={(next) => {
          setTouched(true);
          onCheckedChange?.(next);
        }}
        className={cn(
          "t-toggle relative inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5",
          "bg-track data-checked:bg-ink",
          "border border-transparent outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
          touched && "is-init",
        )}
      >
        <BaseSwitch.Thumb
          className={cn(
            "t-toggle-thumb block size-4 rounded-full bg-ink shadow-[0_1px_2px_#00000066]",
            "transition-[background-color] duration-(--toggle-track) ease-out data-checked:bg-shell",
          )}
        />
      </BaseSwitch.Root>
    </label>
  );
}
