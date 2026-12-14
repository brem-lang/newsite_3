import { useEffect } from "react";
import { useRouterState } from "@tanstack/react-router";
import { initPixel, track, flushQueued } from "@/lib/metaPixel";

/**
 * Sends a Meta Pixel PageView on first load and on every client-side route
 * change (the app is a SPA, so the pixel never sees real page loads after the
 * first). Admin pages are skipped inside lib/metaPixel.
 */
export default function MetaPixel() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => {
    initPixel();
    track("PageView");
    flushQueued();
  }, [pathname]);
  return null;
}
