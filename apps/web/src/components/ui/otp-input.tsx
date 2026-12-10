import { forwardRef } from "react";
import { OTPInput, REGEXP_ONLY_DIGITS, type SlotProps } from "input-otp";
import { cn } from "../../lib/cn";
import { useFieldControl } from "./field";

export interface OtpInputProps {
  value: string;
  onChange: (value: string) => void;
  onComplete?: (value: string) => void;
  length?: number;
  disabled?: boolean;
  autoFocus?: boolean;
  "aria-label"?: string;
  /** Extra element id that describes the code, e.g. "we sent it to …". */
  describedBy?: string;
}

/**
 * Six-digit one-time code, one slot per digit, styled like the inputs.
 * input-otp keeps a single real <input> underneath, so paste, SMS/email
 * autofill (autocomplete="one-time-code") and screen readers all work.
 */
export const OtpInput = forwardRef<HTMLInputElement, OtpInputProps>(function OtpInput(
  { value, onChange, onComplete, length = 6, disabled, autoFocus, describedBy, ...aria },
  ref,
) {
  const control = useFieldControl();
  return (
    <OTPInput
      ref={ref}
      {...control}
      aria-describedby={[describedBy, control["aria-describedby"]].filter(Boolean).join(" ") || undefined}
      {...aria}
      value={value}
      onChange={onChange}
      onComplete={onComplete}
      maxLength={length}
      pattern={REGEXP_ONLY_DIGITS}
      inputMode="numeric"
      autoComplete="one-time-code"
      autoFocus={autoFocus}
      disabled={disabled}
      containerClassName="group/otp flex w-full items-center gap-2 has-disabled:opacity-50"
      render={({ slots }) => (
        <>
          {slots.map((slot, index) => (
            <Slot key={index} {...slot} invalid={Boolean(control["aria-invalid"])} />
          ))}
        </>
      )}
    />
  );
});

function Slot({ char, placeholderChar, isActive, hasFakeCaret, invalid }: SlotProps & { invalid: boolean }) {
  return (
    <div
      className={cn(
        "relative flex h-14 min-w-0 flex-1 items-center justify-center rounded-field bg-field",
        "border border-transparent text-[22px] font-medium tabular-nums text-ink shadow-field",
        "transition-[background-color,box-shadow] duration-200 ease-out",
        isActive && "bg-field-focus shadow-field-focus",
        invalid && "shadow-field-error",
        "forced-colors:border-[CanvasText]",
      )}
    >
      {char ?? <span className="text-ink-placeholder">{placeholderChar}</span>}
      {hasFakeCaret ? (
        <span aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center">
          <span className="h-5 w-px bg-ink motion-safe:animate-[caret-blink_1.1s_ease-out_infinite]" />
        </span>
      ) : null}
    </div>
  );
}
