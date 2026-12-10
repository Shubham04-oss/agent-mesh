import { Outlet, createFileRoute, useLocation } from "@tanstack/react-router";
import { AuthFrame } from "../components/auth/auth-shell";

/**
 * Pathless layout for /sign-in, /sign-up and /sign-in/code. The frame and
 * its scene live here, not in each page, so moving between the pages can
 * play the scene transition instead of remounting the whole screen.
 */
export const Route = createFileRoute("/_auth")({
  component: AuthLayout,
});

function AuthLayout() {
  const pathname = useLocation({ select: (location) => location.pathname });
  return (
    <AuthFrame pathname={pathname}>
      <Outlet />
    </AuthFrame>
  );
}
