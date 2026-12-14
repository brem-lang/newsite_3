import { useEffect } from "react";
import { flushQueued } from "@/lib/metaPixel";

/**
 * Sends a sign-up event stored just before the full-page redirect after
 * registration. No page views: the pixel only tracks account creation.
 */
export default function MetaPixel() {
  useEffect(() => {
    flushQueued();
  }, []);
  return null;
}
