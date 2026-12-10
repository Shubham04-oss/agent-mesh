import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useSession } from "./auth-client";
import { useWarpPhase } from "./warp";

/**
 * Sign-in and sign-up pages send a signed-in visitor straight home. Pass
 * `enabled: false` while a request that signs in is in flight, so the
 * light-speed warp (not this redirect) takes the user home.
 */
export function useRedirectIfSignedIn({ enabled = true }: { enabled?: boolean } = {}) {
  const { data } = useSession();
  const navigate = useNavigate();
  // The light-speed warp owns the navigation once it starts.
  const warping = useWarpPhase() !== "idle";
  useEffect(() => {
    if (enabled && !warping && data?.session) void navigate({ to: "/", replace: true });
  }, [enabled, warping, data?.session, navigate]);
}

/** Basic shape check; the server is the real validator. */
export function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}
