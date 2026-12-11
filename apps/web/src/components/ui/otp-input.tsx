import { forwardRef } from "react";
import { EMAIL_CODE_LENGTH } from "@agent-mesh/shared/auth";
import { OTPField } from "@base-ui/react/otp-field";
import { cn } from "../../lib/cn";
import { useFieldControl } from "./field";

export interface OtpInputProps {
  value: string;
  onChange: (value: string) => void;
  onComplete?: (value: string) => void;
  length?: number;
  disabled?: boolean;
  /** Extra element id that describes the code, e.g. "we sent it to …". */
  describedBy?: string;
}

/**
 * One-time code, one box per digit (56px tall), styled like the inputs (Base UI
 * OTPField). The first box takes the Field's label and id and carries
 * autocomplete="one-time-code"; the others are named "Digit n of 8". Paste,
 * email/SMS autofill and arrow keys come from Base UI. The ref points at the
 * first box, so callers can move focus into the code.
 */
export const OtpInput = forwardRef<HTMLInputElement, OtpInputProps>(function OtpInput(
  { value, onChange, onComplete, length = EMAIL_CODE_LENGTH, disabled, describedBy },
  ref,
) {
  const control = useFieldControl();
  const invalid = Boolean(control["aria-invalid"]);
  return (
    <OTPField.Root
      id={control.id}
      length={length}
      value={value}
      onValueChange={(next) => onChange(next)}
      onValueComplete={(next) => onComplete?.(next)}
      validationType="numeric"
      inputMode="numeric"
      disabled={disabled}
      aria-describedby={[describedBy, control["aria-describedby"]].filter(Boolean).join(" ") || undefined}
      className="flex w-full items-center gap-2 data-disabled:opacity-50"
    >
      {Array.from({ length }, (_, index) => (
        <OTPField.Input
          key={index}
          ref={index === 0 ? ref : undefined}
          aria-label={index === 0 ? undefined : `Digit ${index + 1} of ${length}`}
          aria-invalid={invalid || undefined}
          className={cn(
            "h-14 w-0 min-w-0 flex-1 rounded-field bg-field p-0 text-center text-[22px] font-medium tabular-nums text-ink caret-ink",
            "border border-transparent shadow-field outline-none",
            "transition-[background-color,box-shadow] duration-200 ease-out",
            "focus:bg-field-focus focus:shadow-field-focus",
            "aria-invalid:shadow-field-error aria-invalid:focus:shadow-field-error",
            "forced-colors:border-[CanvasText]",
          )}
        />
      ))}
    </OTPField.Root>
  );
});
