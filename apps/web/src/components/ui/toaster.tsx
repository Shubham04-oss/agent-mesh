import { Toaster as Sonner } from "sonner";
import { CheckIcon, XIcon } from "./icons";

/**
 * The one app-wide Toaster, mounted in __root.tsx. Headless-ish: `unstyled`
 * drops Sonner's look so the glass surface tokens apply without !important,
 * while Sonner keeps stacking, swipe and its own enter/exit motion.
 * Errors stay until dismissed (DESIGN.md › Accessibility); call
 * `toast.error(msg, { duration: Infinity })` for errors that need action.
 */
export function Toaster() {
  return (
    <Sonner
      theme="dark"
      position="top-center"
      offset={20}
      mobileOffset={{ top: "max(16px, env(safe-area-inset-top))", left: 16, right: 16 }}
      gap={8}
      closeButton
      icons={{
        success: <CheckIcon aria-hidden className="text-live" />,
        // No status dots (DESIGN.md): an error toast is words only.
        error: null,
        warning: null,
        info: null,
        close: <XIcon aria-hidden className="size-3.5" />,
      }}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            "surface-glass flex w-full items-start gap-3 rounded-surface px-4 py-3.5 text-[14px] leading-snug text-ink sm:w-[356px]",
          title: "font-medium text-ink text-pretty",
          description: "mt-0.5 text-[13px] text-ink-secondary text-pretty",
          icon: "mt-px flex size-4 shrink-0 items-center justify-center",
          error: "[&_[data-icon]]:text-danger",
          closeButton:
            "order-last ms-auto grid size-6 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-quiet-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-focus",
          actionButton: "ms-auto h-7 shrink-0 rounded-full bg-ink px-3 text-[13px] font-semibold text-ink-inverse",
        },
      }}
    />
  );
}
