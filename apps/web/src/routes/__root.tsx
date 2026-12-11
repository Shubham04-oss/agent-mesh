import { useEffect, type ReactNode } from "react";
import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
} from "@tanstack/react-router";
import appCss from "../styles/app.css?url";
import { Toaster, TooltipProvider } from "../components/ui";
import { AppArrival, WarpOverlay } from "../components/warp-overlay";
import { useSettleGoogleSignIn } from "../lib/last-sign-in";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      // viewport-fit=cover exposes env(safe-area-inset-*); zoom stays enabled
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { name: "theme-color", content: "#000000" },
      { name: "color-scheme", content: "dark" },
      { title: "oryxa" },
    ],
    links: [
      // The latin subset is on every page: fetch it before first paint.
      {
        rel: "preload",
        href: "/fonts/plus-jakarta-sans-latin.woff2",
        as: "font",
        type: "font/woff2",
        crossOrigin: "anonymous",
      },
      { rel: "stylesheet", href: appCss },
      { rel: "icon", href: "/brand/oryxa-app-icon.svg", type: "image/svg+xml" },
    ],
  }),
  component: RootComponent,
});

function RootComponent() {
  useSettleGoogleSignIn();
  // Marks the page interactive (browser tests wait for it before clicking).
  useEffect(() => document.documentElement.setAttribute("data-hydrated", ""), []);
  return (
    <RootDocument>
      <Outlet />
    </RootDocument>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <TooltipProvider>
          {/* Base UI portals stack above the app (Base UI quick start) */}
          <AppArrival>{children}</AppArrival>
        </TooltipProvider>
        <WarpOverlay />
        <Toaster />
        <Scripts />
      </body>
    </html>
  );
}
