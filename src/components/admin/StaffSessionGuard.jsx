import React, { useCallback, useEffect, useRef, useState } from "react";
import { base44, adminSignOutWasIntentional } from "@/api/base44Client";
import { supabaseAdmin } from "@/lib/supabase";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/**
 * Staff session limits for /admin (see WALLET-AND-SESSION-PLAN.md, Part 2).
 * Staff and customers share one auth server, so the shorter staff limits are
 * enforced here, in the admin app:
 *   - signed out after 30 minutes without activity (warning 2 minutes before)
 *   - signed out 12 hours after signing in, active or not
 *   - a staff session that ends on its own (expired / revoked) returns to the
 *     sign-in screen with a message instead of leaving broken panels.
 * Times are kept in sessionStorage, like the staff session itself, so a reload
 * or a laptop waking from sleep is judged on real elapsed time.
 */
export const STAFF_IDLE_LIMIT_MS = 30 * 60_000;
export const STAFF_IDLE_WARNING_MS = 2 * 60_000;
export const STAFF_MAX_SESSION_MS = 12 * 60 * 60_000;

const SIGNED_IN_AT = "bidkita-admin-signed-in-at";
const LAST_ACTIVE_AT = "bidkita-admin-last-active-at";
const SIGNOUT_REASON = "bidkita-admin-signout-reason";
const CHECK_EVERY_MS = 15_000;
const SAVE_ACTIVITY_EVERY_MS = 15_000;
const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"];

const read = (key) => {
  try {
    return Number(window.sessionStorage.getItem(key) || 0);
  } catch {
    return 0;
  }
};
const write = (key, value) => {
  try {
    window.sessionStorage.setItem(key, String(value));
  } catch {
    /* storage unavailable: limits still apply for this page load */
  }
};
const remove = (key) => {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    /* ignore */
  }
};

/** Call right after a successful staff sign-in: starts the 12-hour clock. */
export function startStaffSessionClock() {
  const now = Date.now();
  write(SIGNED_IN_AT, now);
  write(LAST_ACTIVE_AT, now);
  remove(SIGNOUT_REASON);
}

const REASON_TEXT = {
  idle: "You were signed out after 30 minutes of inactivity.",
  max: "Your staff session reached its 12-hour limit. Please sign in again.",
  expired: "Your session has expired. Please sign in again.",
};

/**
 * The message for the sign-in screen. Read-only (safe for StrictMode's double
 * render); the next successful sign-in clears it (startStaffSessionClock).
 */
export function staffSignOutMessage() {
  let reason = "";
  try {
    reason = window.sessionStorage.getItem(SIGNOUT_REASON) || "";
  } catch {
    /* ignore */
  }
  return REASON_TEXT[reason] || "";
}

const formatLeft = (ms) => {
  const secs = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, "0")}` : `${s}s`;
};

export default function StaffSessionGuard({ onSignedOut }) {
  const lastActive = useRef(0);
  const lastSaved = useRef(0);
  const ending = useRef(false);
  const warningRef = useRef(false);
  const [warnLeft, setWarnLeft] = useState(null);

  const end = useCallback(
    async (reason) => {
      if (ending.current) return;
      ending.current = true;
      if (reason) write(SIGNOUT_REASON, reason);
      remove(SIGNED_IN_AT);
      remove(LAST_ACTIVE_AT);
      try {
        await base44.adminAuth.logout();
      } finally {
        onSignedOut?.();
      }
    },
    [onSignedOut],
  );

  const markActive = useCallback((force = false) => {
    // Once the warning is up, only "Stay signed in" counts as activity.
    if (warningRef.current && !force) return;
    const now = Date.now();
    lastActive.current = now;
    if (force || now - lastSaved.current > SAVE_ACTIVITY_EVERY_MS) {
      lastSaved.current = now;
      write(LAST_ACTIVE_AT, now);
    }
  }, []);

  // Clock: idle and maximum-length checks.
  useEffect(() => {
    const now = Date.now();
    if (!read(SIGNED_IN_AT)) write(SIGNED_IN_AT, now); // session from before this feature
    lastActive.current = read(LAST_ACTIVE_AT) || now;

    const check = () => {
      if (ending.current) return;
      const t = Date.now();
      if (t - read(SIGNED_IN_AT) >= STAFF_MAX_SESSION_MS) return end("max");
      const idle = t - lastActive.current;
      if (idle >= STAFF_IDLE_LIMIT_MS) return end("idle");
      const left = STAFF_IDLE_LIMIT_MS - idle;
      if (left <= STAFF_IDLE_WARNING_MS) {
        warningRef.current = true;
        setWarnLeft(left);
      } else if (warningRef.current) {
        warningRef.current = false;
        setWarnLeft(null);
      }
    };

    check(); // catches a reload long after the last activity
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    // While the warning is showing, tick every second for the countdown.
    const fast = window.setInterval(() => warningRef.current && check(), 1000);
    // Timers are paused in background tabs / sleep: re-check on return.
    const onVisible = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(fast);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [end]);

  // Activity tracking.
  useEffect(() => {
    const onActivity = () => markActive();
    ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, onActivity, { passive: true, capture: true }));
    return () => ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, onActivity, { capture: true }));
  }, [markActive]);

  // A staff session that ends without the Log out button (expired, revoked).
  useEffect(() => {
    const { data } = supabaseAdmin.auth.onAuthStateChange((event) => {
      if (event !== "SIGNED_OUT" || ending.current || adminSignOutWasIntentional()) return;
      ending.current = true;
      write(SIGNOUT_REASON, "expired");
      remove(SIGNED_IN_AT);
      remove(LAST_ACTIVE_AT);
      // Outside the auth lock, like the customer handler.
      window.setTimeout(() => onSignedOut?.(), 0);
    });
    return () => data.subscription.unsubscribe();
  }, [onSignedOut]);

  const stay = () => {
    warningRef.current = false;
    setWarnLeft(null);
    markActive(true);
  };

  return (
    <AlertDialog open={warnLeft != null}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Are you still there?</AlertDialogTitle>
          <AlertDialogDescription>
            For security, you'll be signed out of the admin area in {formatLeft(warnLeft ?? 0)} because of inactivity.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => end(null)}>Sign out now</AlertDialogCancel>
          <AlertDialogAction onClick={stay}>Stay signed in</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
