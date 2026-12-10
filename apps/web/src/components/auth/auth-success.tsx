import { useEffect, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { buttonVariants, SuccessCheck, ArrowRightIcon } from "../ui";
import { cn } from "../../lib/cn";

/** How long the success state holds before we open the workspace. */
export const SUCCESS_HOLD_MS = 1400;

/**
 * The success step: the green check, a heading and "Open your workspace".
 * Once `ready` is set, it opens the workspace on its own after a short beat;
 * the button is there for people who don't want to wait.
 */
export function AuthSuccess({ title, sub, ready }: { title: ReactNode; sub: ReactNode; ready: boolean }) {
  const navigate = useNavigate();
  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => void navigate({ to: "/", replace: true }), SUCCESS_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [ready, navigate]);

  return (
    <div className="flex flex-col items-start gap-(--auth-gap)">
      {ready ? <SuccessCheck /> : <span className="size-14" aria-hidden />}
      <header className="mb-2.5 flex flex-col gap-2.5">
        <h1 tabIndex={-1} className="text-[36px] leading-[1.1] font-medium tracking-[-0.035em] text-balance text-ink-strong outline-none max-[860px]:text-[32px]">
          {title}
        </h1>
        <p className="text-[15.5px] leading-normal text-pretty text-ink-secondary">{sub}</p>
      </header>
      <Link to="/" replace className={cn(buttonVariants({ variant: "primary", size: "lg" }), "w-full gap-2.5 pe-[18px]")}>
        Open your workspace
        <ArrowRightIcon className="transition-[translate] duration-200 ease-smooth-out motion-safe:group-hover/button:translate-x-[3px]" />
      </Link>
    </div>
  );
}
