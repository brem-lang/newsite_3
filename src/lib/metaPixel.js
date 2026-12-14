// Meta (Facebook) Pixel for the customer-facing site.
//
// The loader is bundled here instead of Meta's inline <script> snippet, so the
// CSP (scripts/csp.mjs) only has to allow connect.facebook.net, not a new
// inline-script hash. Nothing runs when VITE_META_PIXEL_ID is empty, during
// prerendering, or on /admin.

const PIXEL_ID = import.meta.env.VITE_META_PIXEL_ID || "";
const SCRIPT_SRC = "https://connect.facebook.net/en_US/fbevents.js";

const isAdminPath = (path) => /^\/admin(\/|$)/.test(path);

function enabled() {
  return !!PIXEL_ID && typeof window !== "undefined" && !isAdminPath(window.location.pathname);
}

let started = false;

/** Load fbevents.js and init the pixel once. Safe to call repeatedly. */
export function initPixel() {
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
  // PageView is sent by the router hook (MetaPixel), not here, so the first
  // page is not counted twice.
  w.fbq("init", PIXEL_ID);
}

function send(kind, event, params, eventId) {
  if (!enabled()) return;
  initPixel();
  try {
    const opts = eventId ? { eventID: String(eventId) } : undefined;
    if (params && opts) window.fbq(kind, event, params, opts);
    else if (params) window.fbq(kind, event, params);
    else if (opts) window.fbq(kind, event, {}, opts);
    else window.fbq(kind, event);
  } catch {
    // Tracking must never break the app.
  }
}

/** Standard event: PageView, ViewContent, CompleteRegistration, InitiateCheckout, Purchase... */
export const track = (event, params, eventId) => send("track", event, params, eventId);

/** Custom event, e.g. JoinAuction, PlaceBid. */
export const trackCustom = (event, params, eventId) => send("trackCustom", event, params, eventId);

/**
 * Send an event only once per browser for a given key (e.g. a payment that a
 * member may open several times). Falls back to sending if storage is blocked.
 */
export function trackOnce(key, event, params, eventId) {
  if (!enabled()) return;
  const k = `mp_sent:${key}`;
  try {
    if (window.localStorage.getItem(k)) return;
    window.localStorage.setItem(k, "1");
  } catch {
    // ignore
  }
  track(event, params, eventId ?? key);
}

const NEXT_PAGE_KEY = "mp_next_page";

/**
 * For events that happen right before a full page navigation
 * (window.location.href = ...): the request could be cut off, so the event is
 * stored and sent by flushQueued() on the next page.
 */
export function trackOnNextPage(event, params, eventId) {
  if (!PIXEL_ID || typeof window === "undefined") return;
  try {
    const list = JSON.parse(window.sessionStorage.getItem(NEXT_PAGE_KEY) || "[]");
    list.push({ event, params, eventId });
    window.sessionStorage.setItem(NEXT_PAGE_KEY, JSON.stringify(list));
  } catch {
    track(event, params, eventId);
  }
}

/** Send events stored by trackOnNextPage. Called by the MetaPixel component. */
export function flushQueued() {
  if (!enabled()) return;
  let list = [];
  try {
    list = JSON.parse(window.sessionStorage.getItem(NEXT_PAGE_KEY) || "[]");
    window.sessionStorage.removeItem(NEXT_PAGE_KEY);
  } catch {
    return;
  }
  for (const e of list) track(e.event, e.params, e.eventId);
}
