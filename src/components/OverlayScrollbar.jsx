import { useEffect, useRef } from "react";

/**
 * The site's scrollbars, floating over the content instead of taking up
 * space. Native scrollbars are hidden in styles.css; this draws thin thumbs
 * on the edges of whichever area the mouse is over, only while it is there:
 *  - vertical: the page itself or any panel that scrolls up/down (right edge);
 *  - horizontal: any panel that scrolls sideways, e.g. a wide admin table
 *    (bottom edge).
 * Both thumbs can be dragged. Touch screens keep their own scroll
 * indicators, so nothing is drawn for touch.
 */
const SIZE = 6; // thumb thickness, px
const INSET = 2; // gap from the area's edge, px
const MIN_THUMB = 28;
const HIDE_AFTER = 900; // ms after the last scroll or pointer move
// Layers that open above the nav (dialogs, sheets, drawers, popovers, menus).
const OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [data-vaul-drawer]';

function isScrollable(el, axis) {
  if (!el || el.nodeType !== 1) return false;
  const overflowing = axis === "y" ? el.scrollHeight - el.clientHeight >= 2 : el.scrollWidth - el.clientWidth >= 2;
  if (!overflowing) return false;
  // Areas that deliberately hide their scrollbar stay that way.
  if (el.classList.contains("no-scrollbar")) return false;
  const o = getComputedStyle(el)[axis === "y" ? "overflowY" : "overflowX"];
  return o === "auto" || o === "scroll";
}

function scrollAreaAt(target, axis) {
  for (let el = target; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    if (isScrollable(el, axis)) return el;
  }
  // Only the vertical bar falls back to the page itself.
  if (axis === "x") return null;
  const root = document.scrollingElement || document.documentElement;
  return root.scrollHeight - root.clientHeight > 1 ? root : null;
}

/** One floating thumb for one axis ("y" or "x"). */
function createThumb(thumb, axis, root) {
  const v = axis === "y";
  let area = null;
  let hideTimer = 0;
  let raf = 0;
  let drag = null; // { start, startScroll, ratio }

  const hide = () => {
    if (drag) return;
    thumb.style.opacity = "0";
    // A hidden thumb must not swallow clicks on what's under it.
    thumb.style.pointerEvents = "none";
  };

  const place = () => {
    raf = 0;
    if (!area || !area.isConnected) return hide();
    const isRoot = area === root;
    const rect = isRoot
      ? { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight, width: window.innerWidth, height: window.innerHeight }
      : area.getBoundingClientRect();
    const view = v ? (isRoot ? window.innerHeight : area.clientHeight) : area.clientWidth;
    const total = v ? area.scrollHeight : area.scrollWidth;
    if (total - view < 2) return hide();

    const track = (v ? rect.height : rect.width) - INSET * 2;
    const len = Math.max(MIN_THUMB, (view / total) * track);
    const maxScroll = total - view;
    const rtl = getComputedStyle(area).direction === "rtl";

    if (v) {
      const top = rect.top + INSET + (area.scrollTop / maxScroll) * (track - len);
      const x = rtl ? rect.left + INSET : rect.right - SIZE - INSET;
      thumb.style.transform = `translate(${Math.round(x)}px, ${Math.round(top)}px)`;
      thumb.style.width = `${SIZE}px`;
      thumb.style.height = `${Math.round(len)}px`;
    } else {
      // RTL scrollLeft runs from 0 to -max; the thumb starts at the right edge.
      const progress = Math.min(1, Math.max(0, (rtl ? -area.scrollLeft : area.scrollLeft) / maxScroll));
      const left = rtl
        ? rect.right - INSET - len - progress * (track - len)
        : rect.left + INSET + progress * (track - len);
      const y = rect.bottom - SIZE - INSET;
      thumb.style.transform = `translate(${Math.round(left)}px, ${Math.round(y)}px)`;
      thumb.style.width = `${Math.round(len)}px`;
      thumb.style.height = `${SIZE}px`;
    }
    // Behind the sticky nav and bottom tab bar (z-40) for the page and its
    // panels; on top for areas inside dialogs, sheets and popovers.
    const overlay = !isRoot && area.closest(OVERLAY_SELECTOR);
    thumb.style.zIndex = overlay ? "2147483000" : "30";
    thumb.style.opacity = "1";
    thumb.style.pointerEvents = "auto";
    // Scroll distance per pixel of thumb drag (same sign in RTL: dragging the
    // thumb right moves scrollLeft toward 0 there too).
    thumb.dataset.ratio = String(maxScroll / Math.max(1, track - len));
  };

  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(place);
  };
  const keepAlive = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, HIDE_AFTER);
  };

  const onDown = (e) => {
    if (!area) return;
    e.preventDefault();
    thumb.setPointerCapture(e.pointerId);
    drag = {
      start: v ? e.clientY : e.clientX,
      startScroll: v ? area.scrollTop : area.scrollLeft,
      ratio: Number(thumb.dataset.ratio) || 1,
    };
    thumb.dataset.dragging = "true";
    clearTimeout(hideTimer);
  };
  const onMove = (e) => {
    if (!drag || !area) return;
    const next = drag.startScroll + ((v ? e.clientY : e.clientX) - drag.start) * drag.ratio;
    if (v) area.scrollTop = next;
    else area.scrollLeft = next;
  };
  const onUp = (e) => {
    if (!drag) return;
    drag = null;
    delete thumb.dataset.dragging;
    try { thumb.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    keepAlive();
  };
  thumb.addEventListener("pointerdown", onDown);
  thumb.addEventListener("pointermove", onMove);
  thumb.addEventListener("pointerup", onUp);
  thumb.addEventListener("pointercancel", onUp);

  return {
    get area() { return area; },
    get dragging() { return !!drag; },
    /** Show this axis for `next` (or hide when null). */
    show(next) {
      area = next;
      if (!next) return hide();
      schedule();
      keepAlive();
    },
    /** The area scrolled: move the thumb if it is the one shown. */
    scrolled(el) {
      if (el !== area) return;
      schedule();
      keepAlive();
    },
    resized: schedule,
    hide,
    hold: () => clearTimeout(hideTimer),
    destroy() {
      cancelAnimationFrame(raf);
      clearTimeout(hideTimer);
      thumb.removeEventListener("pointerdown", onDown);
      thumb.removeEventListener("pointermove", onMove);
      thumb.removeEventListener("pointerup", onUp);
      thumb.removeEventListener("pointercancel", onUp);
    },
  };
}

export default function OverlayScrollbar() {
  const yRef = useRef(null);
  const xRef = useRef(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!yRef.current || !xRef.current) return;
    const root = document.scrollingElement || document.documentElement;
    const y = createThumb(yRef.current, "y", root);
    const x = createThumb(xRef.current, "x", root);
    let lastTarget = null;

    const onPointerMove = (e) => {
      if (e.pointerType === "touch" || y.dragging || x.dragging) return;
      if (e.target === yRef.current || e.target === xRef.current) {
        y.hold();
        x.hold();
        return;
      }
      // Only look the areas up again when the pointer is over a new element.
      if (e.target === lastTarget) {
        y.show(y.area);
        x.show(x.area);
        return;
      }
      lastTarget = e.target;
      y.show(scrollAreaAt(e.target, "y"));
      x.show(scrollAreaAt(e.target, "x"));
    };
    const onScroll = (e) => {
      const el = e.target === document ? root : e.target;
      y.scrolled(el);
      x.scrolled(el);
    };
    const onResize = () => { y.resized(); x.resized(); };
    const onLeaveWindow = () => { y.hide(); x.hide(); };

    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("resize", onResize);
    document.documentElement.addEventListener("mouseleave", onLeaveWindow);

    return () => {
      y.destroy();
      x.destroy();
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("resize", onResize);
      document.documentElement.removeEventListener("mouseleave", onLeaveWindow);
    };
  }, []);

  return (
    <>
      <div ref={yRef} className="overlay-scrollbar" aria-hidden="true" />
      <div ref={xRef} className="overlay-scrollbar" aria-hidden="true" />
    </>
  );
}
