import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  useRouterState,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { type ReactNode, useSyncExternalStore } from "react";
import { LazyMotion } from "framer-motion";

import appCss from "../styles.css?url";
import { AuthProvider } from "@/lib/AuthContext";
import { I18nProvider } from "@/lib/i18n";
import { CurrencyProvider } from "@/lib/currency";
import ScrollToTop from "@/components/ScrollToTop";
import RouteProgressBar from "@/components/RouteProgressBar";
import SiteThemeLoader from "@/components/SiteThemeLoader";
import OverlayScrollbar from "@/components/OverlayScrollbar";
import SplashScreen from "@/components/SplashScreen";
import OnboardingScreen from "@/components/OnboardingScreen";
import MetaPixel from "@/components/MetaPixel";
import SiteMaintenanceBanner from "@/components/MaintenanceNotice";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as SonnerToaster } from "sonner";
import { AppShellSkeleton } from "@/components/skeletons/PageSkeleton";

// False while prerendering the shell and during the first (hydrating) client
// render, true afterwards.
const noSubscribe = () => () => {};
const useHydrated = () =>
  useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: { error: Error; reset: () => void }) {
  console.error(error);
  const router = useRouter();

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { name: "theme-color", content: "#091729" },
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-status-bar-style", content: "black-translucent" },
      { name: "apple-mobile-web-app-title", content: "BidKita" },

      { title: "BidKita - Live Online Auction" },
      {
        name: "description",
        content: "Bid on live auctions, track your wallet, and win exclusive items on BidKita.",
      },
      { property: "og:title", content: "BidKita - Live Online Auction" },
      {
        property: "og:description",
        content: "Bid on live auctions, track your wallet, and win exclusive items on BidKita.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        // Inter is the only web font referenced by the design tokens.
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&display=swap",
      },
      { rel: "icon", href: "/favicon.png", type: "image/png" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      { rel: "manifest", href: "/manifest.webmanifest" },

    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  // data-look="flat": no glow shadows, half radius, app-wide (src/styles.css).
  // data-site-theme: the admin > Design theme applies (customer pages only,
  // never /admin). Set here so it is right on the first, server-rendered paint.
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const themed = !/^\/admin(\/|$)/.test(pathname);
  return (
    <html lang="en" data-look="flat" data-site-theme={themed ? "" : undefined}>
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

// framer-motion's animation code loads after first paint; m.* components render
// statically until it arrives.
const loadMotionFeatures = () => import("@/lib/motion-features").then((mod) => mod.default);

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  // D-04: Apache serves the one shell, prerendered for "/", on every URL. If the
  // first client render showed the page (or that route's own pending screen),
  // it would not match the shell and React would throw #418 and rebuild the
  // tree. So the shell and the first client render are always the same splash,
  // and the routes render right after hydration.
  const hydrated = useHydrated();

  return (
    <QueryClientProvider client={queryClient}>
      <LazyMotion features={loadMotionFeatures}>
      <AuthProvider>
        <I18nProvider>
          <CurrencyProvider>
            <ScrollToTop />
            <SiteThemeLoader />
            <OverlayScrollbar />
            <SplashScreen />
            <OnboardingScreen />
            {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
            {hydrated && <MetaPixel />}
            {hydrated && <SiteMaintenanceBanner />}
            {hydrated ? <Outlet /> : <AppShellSkeleton />}
          </CurrencyProvider>
        </I18nProvider>
      </AuthProvider>
      </LazyMotion>
      <RouteProgressBar />
      <Toaster />
      <SonnerToaster position="top-center" richColors />
    </QueryClientProvider>
  );
}
