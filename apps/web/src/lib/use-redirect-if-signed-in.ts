import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useSession } from "./auth-client";

/**
 * Sign-in and sign-up pages send a signed-in visitor straight home. Pass
 * `enabled: false` while a page plays its own success moment first.
 */
export function useRedirectIfSignedIn({ enabled = true }: { enabled?: boolean } = {}) {
  const { data } = useSession();
  const navigate = useNavigate();
  useEffect(() => {
    if (enabled && data?.session) void navigate({ to: "/", replace: true });
  }, [enabled, data?.session, navigate]);
}

/** Basic shape check; the server is the real validator. */
export function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}
