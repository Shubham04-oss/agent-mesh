import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/cn";
import { ArrowRightIcon, SpinnerIcon } from "./icons";

/**
 * Button language (DESIGN.md › Buttons):
 * - fully rounded pills, verb labels, one primary per view
 * - press scales to --press-scale over --press-duration; never when disabled
 * - hover styles only on hover-capable pointers (Tailwind 4 `hover:` compiles
 *   under `@media (hover: hover)`)
 */
export const buttonVariants = cva(
  [
    "group/button relative inline-flex shrink-0 items-center justify-center gap-2 select-none whitespace-nowrap",
    "rounded-full font-sans leading-none [-webkit-tap-highlight-color:transparent]",
    "transition-[scale,background-color,box-shadow,color,opacity]",
    "duration-(--press-duration) ease-press",
    "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
    "not-disabled:not-aria-disabled:not-aria-busy:active:scale-(--press-scale)",
    "aria-busy:cursor-progress",
    "disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
    // forced-colors drops box-shadow: keep a real (transparent) edge
    "border border-transparent",
  ],
  {
    variants: {
      variant: {
        primary: [
          "bg-(image:--button-primary-fill) text-ink-inverse font-semibold shadow-primary",
          "hover:not-disabled:bg-(image:--button-primary-fill-hover) hover:not-disabled:shadow-primary-hover",
        ],
        ghost: [
          "bg-ghost text-ink font-medium shadow-ghost",
          "backdrop-blur-[24px] backdrop-saturate-[1.4] reduced-transparency:backdrop-filter-none",
          "hover:not-disabled:bg-ghost-hover",
        ],
        quiet: ["bg-transparent text-ink-secondary font-medium", "hover:not-disabled:bg-quiet-hover hover:not-disabled:text-ink"],
      },
      size: {
        lg: "h-(--control-lg) px-5 text-[14.5px]",
        md: "h-(--control-md) px-4 text-[14px]",
        sm: "h-(--control-sm) px-3 text-[13px]",
      },
      iconOnly: {
        true: "aspect-square px-0",
        false: "",
      },
    },
    defaultVariants: { variant: "primary", size: "lg", iconOnly: false },
  },
);

type ButtonBaseProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> &
  Omit<VariantProps<typeof buttonVariants>, "iconOnly"> & {
    /** Busy state: sets aria-busy, ignores clicks, keeps the width. */
    loading?: boolean;
    /** What the label swaps to while busy, e.g. "Signing in". */
    loadingLabel?: string;
    /** Leading icon, drawn at the label's stroke weight. */
    icon?: ReactNode;
    /** Trailing arrow that slides on hover: use on forward actions. */
    arrow?: boolean;
  };

/** An icon-only button must carry an accessible name. */
export type ButtonProps =
  | (ButtonBaseProps & { iconOnly?: false; children: ReactNode })
  | (ButtonBaseProps & { iconOnly: true; "aria-label": string; children: ReactNode });

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, iconOnly = false, loading = false, loadingLabel, icon, arrow = false, children, type = "button", onClick, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      // busy, not disabled: it stays focusable (focus isn't lost mid-submit)
      // and keeps full opacity; clicks are ignored until the work finishes
      aria-busy={loading || undefined}
      onClick={loading ? (event) => event.preventDefault() : onClick}
      className={cn(
        buttonVariants({ variant, size, iconOnly }),
        // icon side gets 2px less padding (optical alignment)
        !iconOnly && (arrow || icon) && size !== "sm" && (arrow ? "pe-[18px]" : "ps-[18px]"),
        className,
      )}
      {...props}
    >
      {arrow || loadingLabel ? (
        // Label and arrow cross-swap with their busy versions in place
        // (motion.css › Swap), so the button never changes width.
        <span data-swapped={loading} className="inline-flex items-center gap-2.5">
          {icon}
          <span className="swap">
            <span className="swap-a" aria-hidden={loading && Boolean(loadingLabel)}>
              {children}
            </span>
            {loadingLabel ? (
              <span className="swap-b" aria-hidden={!loading}>
                {loadingLabel}
              </span>
            ) : null}
          </span>
          {arrow ? (
            <span className="swap" aria-hidden>
              <span className="swap-a swap-icon flex">
                <ArrowRightIcon className="transition-[translate] duration-200 ease-smooth-out motion-safe:group-enabled/button:group-hover/button:translate-x-[3px]" />
              </span>
              <span className="swap-b swap-icon flex">
                <SpinnerIcon />
              </span>
            </span>
          ) : null}
        </span>
      ) : (
        <>
          <span className={cn("inline-flex items-center gap-2.5", loading && "invisible")}>
            {icon}
            {children}
          </span>
          {loading ? (
            <span className="absolute inset-0 grid place-items-center">
              <SpinnerIcon aria-hidden />
            </span>
          ) : null}
        </>
      )}
    </button>
  );
});
