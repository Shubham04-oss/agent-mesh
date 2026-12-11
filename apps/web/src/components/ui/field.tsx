import {
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import { cn } from "../../lib/cn";
import { EyeIcon, EyeOffIcon } from "./icons";

interface FieldContextValue {
  id: string;
  messageId: string;
  invalid: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

/** Reads the surrounding Field: the id, aria-describedby and invalid state. */
export function useFieldControl() {
  const field = useContext(FieldContext);
  return {
    id: field?.id,
    "aria-describedby": field?.messageId,
    "aria-invalid": field?.invalid ? (true as const) : undefined,
  };
}

/**
 * Error state shake (transitions.dev #12): 6px → −6px → 4px → 0 over 280ms.
 * Replays every time `trigger` changes while `active` is true. Wrap a single
 * field, or a whole group when one error covers several fields (a wrong
 * email-and-password pair shakes both).
 */
export function Shake({ active, trigger, className, children }: { active: boolean; trigger: unknown; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !active) return;
    el.classList.remove("is-shaking");
    void el.offsetWidth; // reflow so the keyframes restart
    el.classList.add("is-shaking");
    const timer = window.setTimeout(() => el.classList.remove("is-shaking"), 320);
    return () => window.clearTimeout(timer);
  }, [active, trigger]);
  return (
    <div ref={ref} className={cn("t-input", className)}>
      {children}
    </div>
  );
}

export interface FieldProps {
  label: ReactNode;
  /** Sits at the end of the label row, e.g. "Email me a code instead". */
  labelAside?: ReactNode;
  /** Help text under the control. An error replaces it in the same slot. */
  help?: ReactNode;
  /** The message shown under this field. */
  error?: string | null;
  /** A next step shown after the error, e.g. a "Create one" link. */
  errorAction?: ReactNode;
  /** Marks the control invalid without a message of its own (the message is on a sibling field). */
  invalid?: boolean;
  /** Bump to replay the shake and re-announce a repeated error. */
  errorKey?: number;
  /**
   * Point the control's aria-describedby at another element instead of this
   * field's own message slot: e.g. the sibling field that shows a shared error.
   */
  describedBy?: string;
  /** Shake this field on error. Turn off when a surrounding <Shake> owns it. */
  shake?: boolean;
  id?: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

/**
 * Label above the control; help or error below it, in one slot that is the
 * control's aria-describedby and a polite status region, so a new error is
 * announced even while focus is already in the field. The slot opens with a
 * grid-rows reveal (250ms) and the text fades in (280ms), so nothing jumps.
 */
export function Field({ label, labelAside, help, error, errorAction, invalid, describedBy, errorKey = 0, shake = true, id: idProp, className, style, children }: FieldProps) {
  const autoId = useId();
  const id = idProp ?? `field${autoId}`;
  const messageId = `${id}-message`;
  const isInvalid = invalid ?? Boolean(error);
  const message = error ?? help;
  // A zero-width space on alternate attempts makes a repeated, identical
  // error a new announcement.
  const announced = error && errorKey % 2 ? `${error}​` : message;

  const control = shake ? (
    <Shake active={Boolean(error)} trigger={errorKey}>
      {children}
    </Shake>
  ) : (
    children
  );

  return (
    <FieldContext.Provider value={{ id, messageId: describedBy ?? messageId, invalid: isInvalid }}>
      <div className={cn("flex flex-col", className)} style={style}>
        <div className="mb-2 flex min-h-[18px] items-baseline justify-between gap-3">
          <label htmlFor={id} className="text-[12.5px] leading-[18px] font-medium tracking-[0.01em] text-ink-secondary">
            {label}
          </label>
          {labelAside}
        </div>
        {control}
        <div
          className={cn(
            "grid transition-[grid-template-rows] duration-(--duration-fast) ease-smooth-out",
            message ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
          )}
        >
          <p
            id={messageId}
            role="status"
            // pt lives inside the collapsing track, so an empty slot takes no space
            className={cn("min-h-0 overflow-hidden pt-2 text-[12.5px] leading-[18px] text-pretty", error ? "text-danger" : "text-ink-muted")}
          >
            <span className="msg-text" data-shown={Boolean(message)}>
              {announced}
              {error && errorAction ? <span className="text-ink-secondary"> {errorAction}</span> : null}
            </span>
          </p>
        </div>
      </div>
    </FieldContext.Provider>
  );
}

const inputClass = cn(
  "block h-(--control-lg) w-full rounded-field bg-field px-[15px] text-ink caret-ink",
  // 16px on touch and narrow screens so iOS never zooms into the field
  "text-[14.5px] pointer-coarse:text-base max-[860px]:text-base",
  "border border-transparent shadow-field outline-none",
  "transition-[background-color,box-shadow] duration-200 ease-out",
  "placeholder:text-ink-placeholder",
  "focus:bg-field-focus focus:shadow-field-focus",
  "aria-invalid:shadow-field-error aria-invalid:focus:shadow-field-error",
  "disabled:cursor-not-allowed disabled:opacity-50",
  // keep autofill on the dark surface
  "autofill:shadow-[inset_0_0_0_100px_#0d0d0f,inset_0_0_0_0.5px_#ffffff14] autofill:[-webkit-text-fill-color:var(--ink-primary)]",
  "forced-colors:border-[CanvasText]",
);

export type InputProps = InputHTMLAttributes<HTMLInputElement>;

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ className, ...props }, ref) {
  const control = useFieldControl();
  return <input ref={ref} {...control} {...props} className={cn(inputClass, className)} />;
});

/** Password input with a show/hide toggle inside the field (eye ↔ eye-off swap). */
export const PasswordInput = forwardRef<HTMLInputElement, Omit<InputProps, "type">>(function PasswordInput(
  { className, ...props },
  ref,
) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <Input ref={ref} type={visible ? "text" : "password"} className={cn("pe-[52px]", className)} {...props} />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        data-swapped={visible}
        className={cn(
          "absolute top-[5px] right-[5px] grid size-10 place-items-center rounded-full text-ink-secondary",
          "transition-[color,scale] duration-(--press-duration) ease-press hover:text-ink active:scale-(--press-scale)",
          "outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus",
        )}
      >
        <span className="swap" aria-hidden>
          <span className="swap-a swap-icon flex">
            <EyeIcon />
          </span>
          <span className="swap-b swap-icon flex">
            <EyeOffIcon />
          </span>
        </span>
      </button>
    </div>
  );
});
