import {
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import { cn } from "../../lib/cn";
import { EyeIcon, EyeOffIcon } from "./icons";

interface FieldContextValue {
  id: string;
  messageId: string;
  invalid: boolean;
  hasMessage: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

/** Reads the surrounding Field: the id, aria-describedby and invalid state. */
export function useFieldControl() {
  const field = useContext(FieldContext);
  return {
    id: field?.id,
    "aria-describedby": field?.hasMessage ? field.messageId : undefined,
    "aria-invalid": field?.invalid ? (true as const) : undefined,
  };
}

export interface FieldProps {
  label: ReactNode;
  /** Sits at the end of the label row, e.g. a "Email me a code" link. */
  labelAside?: ReactNode;
  /** Help text under the control. An error replaces it in the same slot. */
  help?: ReactNode;
  error?: string | null;
  /** Bump to replay the shake for a repeated error (same message, new attempt). */
  errorKey?: number;
  id?: string;
  className?: string;
  children: ReactNode;
}

/**
 * Label above the control, help or error below it. A new error shakes the
 * control (transitions.dev error state shake) and is announced through the
 * control's aria-describedby. The error stays until the field changes.
 */
export function Field({ label, labelAside, help, error, errorKey = 0, id: idProp, className, children }: FieldProps) {
  const autoId = useId();
  const id = idProp ?? `field${autoId}`;
  const messageId = `${id}-message`;
  const invalid = Boolean(error);
  const shakeRef = useRef<HTMLDivElement>(null);

  // Replay the shake from a clean baseline whenever a new error arrives.
  useEffect(() => {
    const el = shakeRef.current;
    if (!el || !error) return;
    el.classList.remove("is-shaking");
    void el.offsetWidth; // reflow so the animation restarts
    el.classList.add("is-shaking");
    const timer = window.setTimeout(() => el.classList.remove("is-shaking"), 320);
    return () => window.clearTimeout(timer);
  }, [error, errorKey]);

  const message = error ?? help;

  return (
    <FieldContext.Provider value={{ id, messageId, invalid, hasMessage: Boolean(message) }}>
      <div className={cn("flex flex-col", className)}>
        <div className="mb-2 flex min-h-[18px] items-baseline justify-between gap-3">
          <label htmlFor={id} className="text-[12.5px] leading-[18px] font-medium tracking-[0.01em] text-ink-secondary">
            {label}
          </label>
          {labelAside}
        </div>
        <div ref={shakeRef} className="t-input" data-invalid={invalid || undefined}>
          {children}
        </div>
        {/* Help and error share one slot; fields without help grow the
            slot open with the grid-rows reveal instead of jumping. */}
        <div
          className={cn(
            "grid transition-[grid-template-rows] duration-(--duration-fast) ease-smooth-out",
            message ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
          )}
        >
          <p
            id={messageId}
            className={cn(
              // pt lives inside the collapsing track, so an empty slot takes no space
              "min-h-0 overflow-hidden pt-2 text-[12.5px] leading-[18px] text-pretty transition-colors duration-(--duration-quick)",
              invalid ? "text-danger" : "text-ink-muted",
            )}
          >
            {message}
          </p>
        </div>
        {/* Errors that arrive while focus is already in the field (a wrong
            password, a wrong code) are not re-read from aria-describedby,
            so announce them politely too. Mounted empty, then filled. */}
        <span role="status" className="sr-only">
          {error ? `${error}${errorKey ? "\u200b".repeat(errorKey % 2) : ""}` : ""}
        </span>
      </div>
    </FieldContext.Provider>
  );
}

const inputClass = cn(
  "block h-(--control-lg) w-full rounded-field bg-field px-[15px] text-ink caret-ink",
  // 16px on touch so iOS never zooms into the field; 15px with a mouse
  "text-base pointer-fine:text-[15px]",
  "border border-transparent shadow-field outline-none",
  "transition-[background-color,box-shadow] duration-(--duration-quick) ease-out",
  "placeholder:text-ink-placeholder",
  "focus:bg-field-focus focus:shadow-field-focus",
  "aria-invalid:shadow-field-error aria-invalid:focus:shadow-field-error",
  "disabled:cursor-not-allowed disabled:opacity-50",
  // keep autofill on the dark surface
  "autofill:shadow-[inset_0_0_0_100px_#0d0d0f,inset_0_0_0_0.5px_#ffffff14] autofill:[-webkit-text-fill-color:var(--ink-primary)]",
);

export type InputProps = InputHTMLAttributes<HTMLInputElement>;

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ className, ...props }, ref) {
  const control = useFieldControl();
  return <input ref={ref} {...control} {...props} className={cn(inputClass, className)} />;
});

/** Password input with a show/hide toggle inside the field. */
export const PasswordInput = forwardRef<HTMLInputElement, Omit<InputProps, "type">>(function PasswordInput(
  { className, ...props },
  ref,
) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <Input ref={ref} type={visible ? "text" : "password"} className={cn("pe-12", className)} {...props} />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        className={cn(
          "absolute inset-y-0 end-1 my-auto grid size-10 place-items-center rounded-[10px] text-ink-muted",
          "transition-colors duration-(--duration-quick) ease-out hover:text-ink",
          "outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus",
        )}
      >
        {visible ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
      </button>
    </div>
  );
});
