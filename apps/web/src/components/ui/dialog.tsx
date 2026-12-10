import type { ReactElement, ReactNode } from "react";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { cn } from "../../lib/cn";
import { CloseIcon } from "./icons";

export interface DialogProps {
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Usually one primary and one quiet Button. */
  actions?: ReactNode;
}

/**
 * Modal dialog (Base UI Dialog + transitions.dev modal). Centred, so it
 * scales from the centre: in from 0.96 over 250ms, out over 150ms. Focus is
 * trapped inside and returns to the trigger; Escape and the backdrop close it.
 */
export function Dialog({ trigger, open, onOpenChange, title, description, children, actions }: DialogProps) {
  return (
    <BaseDialog.Root open={open} onOpenChange={(next) => onOpenChange?.(next)}>
      {trigger ? <BaseDialog.Trigger render={trigger} /> : null}
      <BaseDialog.Portal>
        <BaseDialog.Backdrop
          className={cn(
            "fixed inset-0 bg-shell/70 transition-opacity duration-(--modal-open-dur) ease-(--modal-ease)",
            "data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-(--modal-close-dur)",
          )}
        />
        <BaseDialog.Viewport className="fixed inset-0 grid place-items-center p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <BaseDialog.Popup
            className={cn(
              "surface-glass relative flex w-full max-w-[440px] flex-col gap-5 rounded-dialog p-6 text-ink outline-none",
              "max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain",
              "transition-[opacity,scale] duration-(--modal-open-dur) ease-(--modal-ease)",
              "data-starting-style:opacity-0 motion-safe:data-starting-style:scale-(--modal-scale)",
              "data-ending-style:opacity-0 data-ending-style:duration-(--modal-close-dur) motion-safe:data-ending-style:scale-(--modal-scale)",
            )}
          >
            <div className="flex flex-col gap-1.5 pe-8">
              <BaseDialog.Title className="text-[18px] leading-tight font-semibold tracking-[-0.02em] text-balance">{title}</BaseDialog.Title>
              {description ? (
                <BaseDialog.Description className="text-[14px] leading-normal text-ink-secondary text-pretty">{description}</BaseDialog.Description>
              ) : null}
            </div>
            {children}
            {actions ? <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">{actions}</div> : null}
            <BaseDialog.Close
              aria-label="Close"
              className={cn(
                "absolute top-4 right-4 grid size-8 place-items-center rounded-full text-ink-muted",
                "transition-colors duration-(--duration-quick) ease-out hover:bg-quiet-hover hover:text-ink",
                "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
              )}
            >
              <CloseIcon aria-hidden />
            </BaseDialog.Close>
          </BaseDialog.Popup>
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
