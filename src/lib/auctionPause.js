import { useSyncExternalStore } from "react";

/**
 * Maintenance stops every auction clock: while it is on, "now" for an auction
 * stays at the moment it was switched on. When it is switched off the database
 * moves the end times forward by the same amount (track_maintenance), so the
 * countdowns continue where they stopped. Set by useAuctionPauseSync (queries/config.js).
 */
let pausedAt = null;
const listeners = new Set();

export function setAuctionPause(at) {
  if (at === pausedAt) return;
  pausedAt = at;
  for (const l of listeners) l();
}

/** The time (ms) an auction's clock shows: `now`, or the moment it was paused. */
export function auctionClock(auction, now) {
  if (pausedAt === null) return now;
  // Started by staff during the pause: stopped at its own start.
  const started = auction?.start_time ? new Date(auction.start_time).getTime() : 0;
  return Math.min(now, Math.max(pausedAt, started));
}

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const getPause = () => pausedAt;
const getServerPause = () => null;

/** When the clocks stopped (ms), or null. Re-renders the caller when that changes. */
export const useAuctionPause = () => useSyncExternalStore(subscribe, getPause, getServerPause);
