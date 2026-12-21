/**
 * Live updates for one auction leave out who joined, leads or won (the
 * database hides those columns). When one of these fields changes, the row
 * must be read again: applying the new price without the new leader could,
 * for example, make auto-bid outbid its own user.
 */
const REREAD_ON = ["status", "round", "current_price", "subscriber_count", "winner_name", "paid", "void_reason"];
const REREAD_ON_TIME = ["start_time", "end_time"];

const time = (v) => (v ? new Date(v).getTime() : 0);

/** Does this live update need a fresh read of the cached auction row? */
export function needsReread(prev, row) {
  if (!prev || !row) return true;
  return (
    REREAD_ON.some((k) => k in row && String(row[k] ?? "") !== String(prev[k] ?? "")) ||
    REREAD_ON_TIME.some((k) => k in row && time(row[k]) !== time(prev[k]))
  );
}

/**
 * Runs `fn` at once, then at most once per `ms` while calls keep coming (the
 * last one is never lost). Returns { run, cancel }.
 */
export function throttled(fn, ms) {
  let timer = null;
  let last = 0;
  const fire = () => {
    timer = null;
    last = Date.now();
    fn();
  };
  return {
    run: () => {
      if (timer) return;
      const wait = last + ms - Date.now();
      if (wait <= 0) fire();
      else timer = setTimeout(fire, wait);
    },
    cancel: () => clearTimeout(timer),
  };
}
