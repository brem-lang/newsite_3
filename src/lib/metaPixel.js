// Meta (Facebook) Pixel for the customer-facing site.
//
// Only one event is sent: CompleteRegistration, when a member creates an
// account. The pixel script is not loaded at all until then, so no page
// views, logins or other activity reach Meta. Meta's automatic events (button clicks,
// page metadata) are turned off with autoConfig.
//
// The loader is bundled here instead of Meta's inline <script> snippet, so the
// CSP (scripts/csp.mjs) only has to allow connect.facebook.net, not a new
// inline-script hash. Nothing runs when VITE_META_PIXEL_ID is empty, during
// prerendering, or on /admin.

const PIXEL_ID = import.meta.env.VITE_META_PIXEL_ID || "";
const SCRIPT_SRC = "https://connect.facebook.net/en_US/fbevents.js";
const NEXT_PAGE_KEY = "mp_next_page";

const isAdminPath = (path) => /^\/admin(\/|$)/.test(path);

function enabled() {
  return !!PIXEL_ID && typeof window !== "undefined" && !isAdminPath(window.location.pathname);
}

let started = false;

function initPixel() {
  if (started || !enabled()) return;
  started = true;
  const w = window;
  if (!w.fbq) {
    // Meta's standard queue stub: calls made before fbevents.js loads are queued.
    const fbq = function (...args) {
      if (fbq.callMethod) fbq.callMethod(...args);
      else fbq.queue.push(args);
    };
    fbq.push = fbq;
    fbq.loaded = true;
    fbq.version = "2.0";
    fbq.queue = [];
    w.fbq = fbq;
    if (!w._fbq) w._fbq = fbq;
    const s = document.createElement("script");
    s.async = true;
    s.src = SCRIPT_SRC;
    document.head.appendChild(s);
  }
  w.fbq("set", "autoConfig", false, PIXEL_ID);
  w.fbq("init", PIXEL_ID);
}

function send(kind, event, params) {
  if (!enabled()) return;
  initPixel();
  try {
    window.fbq(kind, event, params);
  } catch {
    // Tracking must never break the app.
  }
}

/**
 * A member finished signing up. Sign-up leaves the page with a full
 * navigation (window.location.href), which could cut the request off, so the
 * event is stored and sent by flushQueued() on the next page.
 */
export function trackRegistrationOnNextPage() {
  if (!PIXEL_ID || typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(NEXT_PAGE_KEY, "CompleteRegistration");
  } catch {
    send("track", "CompleteRegistration", { status: true });
  }
}

/** Send a stored sign-up event, if any. Called once by the MetaPixel component. */
export function flushQueued() {
  if (!enabled()) return;
  let event = null;
  try {
    event = window.sessionStorage.getItem(NEXT_PAGE_KEY);
    window.sessionStorage.removeItem(NEXT_PAGE_KEY);
  } catch {
    return;
  }
  if (event === "CompleteRegistration") send("track", "CompleteRegistration", { status: true });
}
