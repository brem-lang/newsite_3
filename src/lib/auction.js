import { formatNumber } from "@/lib/currency";
import { auctionClock } from "@/lib/auctionPause";
// Auction status helpers shared across pages.

/**
 * Seat target that closes a round (mirrors the backend closeQuota).
 * Reaching it is what allows a live round to settle when its timer expires.
 */
export function closeQuota(auction) {
  // Minimum target only — extra participants above it are always welcome.
  return Number(auction?.min_participants || 0) || Number(auction?.max_subscribers || 0);
}

export function seatsFull(auction) {
  const quota = closeQuota(auction);
  if (quota <= 0) return true;
  return (auction?.subscriber_ids || []).length >= quota;
}

export function effectiveStatus(auction, now = Date.now()) {
  if (!auction) return "open";
  // Archived = an ended auction staff moved off the active list; bidders
  // still see it among closed auctions. (Admin tells them apart itself.)
  if (auction.status === "ended" || auction.status === "archived") return "ended";
  if (auction.status === "live" && auction.end_time) {
    const expired = auctionClock(auction, now) >= new Date(auction.end_time).getTime();
    if (!expired) return "live";
    // Timer expired: only count as ended once seats are full. The backend
    // restarts the timer for another full duration when seats are still open,
    // so we must not flash "ended" here before that restart happens.
    return seatsFull(auction) ? "ended" : "live";
  }
  return auction.status || "open";
}

export function timeRemaining(auction, now = Date.now()) {
  if (!auction || !auction.end_time) return 0;
  return Math.max(0, new Date(auction.end_time).getTime() - auctionClock(auction, now));
}

export function formatCountdown(ms) {
  const total = Math.floor(ms / 1000);
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const hh = String(h).padStart(2, "0");
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  if (d > 0) return `${String(d).padStart(2, "0")}:${hh}:${mm}:${ss}`;
  return h > 0 ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Countdown for tight spaces (rings/badges). Long remainders read as
 * human units ("4 months 3 days", "2 days 6h") instead of a huge
 * 124:23:58:46 clock; under a day it falls back to hh:mm:ss.
 */
export function formatCountdownCompact(ms, t) {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total >= 86400) return formatDuration(Math.floor(total / 60), t);
  return formatCountdown(ms);
}

/**
 * Ultra-short countdown for circular badges where space is very tight.
 * >= 1 month: "2mo 5d" | >= 1 day: "14d 4h" | else hh:mm:ss / mm:ss.
 */
export function formatCountdownRing(ms) {
  const totalMin = Math.max(0, Math.floor(ms / 60000));
  if (totalMin < 1440) return formatCountdown(ms);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const mo = Math.floor(d / 30);
  if (mo >= 1) {
    const rd = d % 30;
    return rd > 0 ? `${mo}mo ${rd}d` : `${mo}mo`;
  }
  return h > 0 ? `${d}d ${h}h` : `${d}d`;
}


/**
 * Human-readable round length. Durations are stored in minutes but authored
 * and displayed in hours/days/months/years: 45 -> "45m", 180 -> "3h",
 * 1440 -> "1 day", 3000 -> "2 days 2h", 43200 -> "1 month",
 * 525600 -> "1 year", 800000 -> "1 year 6 months".
 */
export function formatDuration(minutes, t) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  const labels = {
    minutes: t?.auction?.minutes || "min",
    hours: t?.auction?.hours || "h",
    day: t?.auction?.day || "day",
    days: t?.auction?.days || "days",
    month: t?.auction?.month || "month",
    months: t?.auction?.months || "months",
    year: t?.auction?.year || "year",
    years: t?.auction?.years || "years",
  };
  if (total === 0) return `0${labels.minutes}`;
  if (total < 60) return `${total}${labels.minutes}`;
  const MIN_DAY = 1440;
  const MIN_MONTH = 30 * MIN_DAY;
  const MIN_YEAR = 365 * MIN_DAY;
  const y = Math.floor(total / MIN_YEAR);
  const mo = Math.floor((total % MIN_YEAR) / MIN_MONTH);
  const d = Math.floor((total % MIN_MONTH) / MIN_DAY);
  const h = Math.floor((total % MIN_DAY) / 60);
  const m = total % 60;
  const parts = [];
  if (y > 0) parts.push(`${y} ${y === 1 ? labels.year : labels.years}`);
  if (mo > 0) parts.push(`${mo} ${mo === 1 ? labels.month : labels.months}`);
  if (y === 0 && mo === 0 && d > 0) parts.push(`${d} ${d === 1 ? labels.day : labels.days}`);
  if (y === 0 && mo === 0 && h > 0) parts.push(`${h}${labels.hours}`);
  if (y === 0 && mo === 0 && d === 0 && m > 0) parts.push(`${m}${labels.minutes}`);
  return parts.join(" ");
}

/** Minutes -> hours for admin inputs (trims trailing zeros). */
export function minutesToHours(minutes) {
  const h = (Number(minutes) || 0) / 60;
  return Number(h.toFixed(4));
}

/** Hours -> minutes for storage. */
export function hoursToMinutes(hours) {
  return Math.max(1, Math.round((Number(hours) || 0) * 60));
}


export function isSubscribed(auction, userId) {
  return (auction?.subscriber_ids || []).includes(userId);
}
/* ---------------- sealed "closest to the price" mode ---------------- */

/** True for a Closest to Price auction: the highest unique number below the price wins. */
export function isClosestMode(auction) {
  return auction?.mode === "closest";
}

/**
 * The sealed number space is always cent-granular: every whole currency unit
 * holds exactly 100 numbers (x.01 … x+1.00). `bid_increment` only drives
 * ascending auctions, so it must never shrink the closest-price pool.
 */
export const NUMBER_STEP = 0.01;

/** Step users must respect when submitting a sealed number. */
export function sealedStep() {
  return NUMBER_STEP;
}

/** Rounds a number to the nearest valid two-decimal number. */
export function snapToStep(auction, amount) {
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return "";
  const cents = Math.max(1, Math.round(amt * 100));
  return (cents / 100).toFixed(2);
}

/**
 * Size of the number pool for a closest-price auction, in whole numbers:
 * target 1.00 -> 100 numbers, target 500 -> 50,000 numbers.
 */
export function totalNumbers(auction) {
  const target = Number(auction?.target_price || 0);
  if (!(target > 0)) return 0;
  return Math.round(target * 100);
}

/** Pool breakdown given how many distinct numbers are already taken. */
export function numberPool(auction, usedNumbers = 0) {
  const total = totalNumbers(auction);
  const used = Math.min(Math.max(Number(usedNumbers) || 0, 0), total);
  const free = Math.max(total - used, 0);
  return { total, used, free, freePct: total > 0 ? Math.round((free / total) * 100) : 0 };
}

/**
 * Validates a sealed number client-side (the database re-checks it).
 * Returns null when valid, otherwise an error code.
 */
export function validClosestAmount(auction, amount, bidState) {
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return "errOutOfRange";
  // Integer-cent math avoids float artefacts like 0.3 / 0.1 = 2.9999999.
  const cents = Math.round(amt * 100);
  if (Math.abs(amt * 100 - cents) > 1e-6) return "errBadStep";
  // $0.01 up to one cent below the selling price; the price itself is refused.
  const targetCents = Math.round(Number(auction?.target_price || 0) * 100);
  if (cents < 1 || (targetCents > 0 && cents >= targetCents)) return "errOutOfRange";
  // With the player's bid state, also refuse a number that is already
  // cancelled and one they already submitted, before any confirm screen.
  // The server refuses both too; this only saves the round trip.
  if (bidState) {
    const same = (n) => Math.round(Number(n) * 100) === cents;
    const mine = bidState.mine || [];
    if ((bidState.burned || []).some(same) || mine.some((m) => m.burned && same(m.amount))) return "errNumberBurned";
    if (mine.some((m) => same(m.amount))) return "errDuplicateOwn";
  }
  return null;
}

/**
 * The headline price for cards and stats. A Closest to Price auction has no
 * running price (the winner pays the selling price), so it shows its selling
 * price; a highest-bid auction shows its current price.
 */
export function headlinePrice(auction) {
  if (!auction) return 0;
  return Number((isClosestMode(auction) ? auction.target_price : auction.current_price) || 0);
}

/** Label key (t.auction.*) that goes with headlinePrice(). */
export function headlinePriceLabel(auction) {
  return isClosestMode(auction) ? "sealedTarget" : "currentPrice";
}

/** Highest number a player may submit: one cent below the selling price. */
export function maxOpenNumber(auction) {
  const targetCents = Math.round(Number(auction?.target_price || 0) * 100);
  return Math.max(targetCents - 1, 0) / 100;
}

/**
 * Closest to Price limits for one player, mirrored from place_closest_bid:
 * free numbers first ($0 each), then up to extraMax numbers at extraPrice each.
 * Cancelled (duplicate) numbers count toward both.
 */
export function openNumbersQuota(auction, bidState) {
  const used = (bidState?.mine || []).length;
  const freeQuota = Math.max(Number(bidState?.free_quota ?? auction?.bids_per_participant ?? 0), 1);
  const extraPrice = Math.max(Number(bidState?.extra_bid_price ?? auction?.extra_bid_price ?? 0), 0);
  // Credits bought under the old pre-pay flow are already paid for.
  const prepaid = Math.max(Number(bidState?.credits || 0), 0);
  const extraMax = extraPrice > 0
    ? Math.max(Number(bidState?.extra_max ?? auction?.max_extra_numbers ?? 0), 0)
    : 0;
  const freeTotal = freeQuota + prepaid;
  const cap = freeQuota + Math.max(extraMax, prepaid);
  const freeLeft = Math.max(freeTotal - used, 0);
  const extraUsed = Math.max(used - freeTotal, 0);
  const extraLeft = Math.max(cap - Math.max(used, freeTotal), 0);
  const reached = used >= cap;
  const nextFee = !reached && used >= freeTotal ? extraPrice : 0;
  return { used, freeQuota, freeTotal, freeLeft, extraPrice, extraMax, extraUsed, extraLeft, cap, reached, nextFee };
}



/**
 * Headline price for cards: sealed auctions advertise the selling price until
 * they end, then show the winning number.
 */
export function displayPrice(auction, status) {
  if (isClosestMode(auction) && status !== "ended") return Number(auction?.target_price || 0);
  return Number(auction?.current_price || 0);
}

/** i18n key for the headline price label. */
export function displayPriceKey(auction, status) {
  return isClosestMode(auction) && status !== "ended" ? "sealedTarget" : "currentPrice";
}

/**
 * When an open auction starts, for member-facing hints: "Starts 12 Dec, 01:00"
 * for a scheduled auction (it waits for that time even after people join),
 * otherwise the "starts on first join" text.
 *   texts: { firstJoin, startsAt } where startsAt contains "{date}".
 */
export function startHint(auction, { firstJoin, startsAt }) {
  const at = auction?.scheduled_start_time ? new Date(auction.scheduled_start_time) : null;
  if (!at || Number.isNaN(at.getTime())) return firstJoin;
  const date = at.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return (startsAt || "Starts {date}").replace("{date}", date);
}

/** Marker for "every number this player submitted here was cancelled". */
export const BID_CANCELLED = "cancelled";

/**
 * The value cards show as "Your bid" for each auction, from the player's own
 * bid rows ({ auction_id, user_id, amount, archived, burned }).
 * Closest to Price: the HIGHEST valid (not cancelled) number, since the
 * highest unique number wins; BID_CANCELLED when every number was cancelled.
 * Other modes: the highest bid.
 */
export function myBidsByAuction(bids, userId, auctionsById = {}) {
  const best = {};
  const sawCancelled = {};
  for (const b of bids || []) {
    if (b.archived || !userId || b.user_id !== userId) continue;
    const id = b.auction_id;
    const amount = Number(b.amount);
    if (isClosestMode(auctionsById[id])) {
      if (b.burned) { sawCancelled[id] = true; continue; }
      if (best[id] == null || amount > best[id]) best[id] = amount;
    } else if (best[id] == null || amount > best[id]) {
      best[id] = amount;
    }
  }
  for (const id of Object.keys(sawCancelled)) if (best[id] == null) best[id] = BID_CANCELLED;
  return best;
}

/** "Your bid: $12.34", "Your best number: $0.42" or "All your numbers were cancelled". */
export function yourBidText(t, value, symbol, auction) {
  if (value == null) return null;
  const A = t.auction;
  if (value === BID_CANCELLED) return A.yourNumbersCancelled || "All your numbers were cancelled";
  const label = isClosestMode(auction) ? A.yourBestNumber || A.yourBid : A.yourBid;
  return `${label}: ${symbol || ""}${formatNumber(value)}`;
}

/**
 * Why a finished round has no winner, from its own bids (pass every bid of
 * the auction; only the auction's current round is counted):
 *   "cancelled"    auction was cancelled (voided), everyone refunded
 *   "allCancelled" numbers were placed but none was unique (Closest to Price), refunded
 *   "unpaid"       there was a winner, but every winner offered was voided for
 *                  not paying (Closest to Price: refunded)
 *   "noBids"       nobody placed a number / bid
 * Returns null while the auction has a winner.
 */
export function noWinnerReason(auction, bids = []) {
  if (!auction || auction.winner_id) return null;
  const voided = voidKind(auction);
  if (voided) return voided === "noWinner" ? "notEnough" : "cancelled";
  const round = Number(auction.round || 1);
  const mine = (bids || []).filter((b) => b.auction_id === auction.id && Number(b.round || 1) === round);
  if (!mine.length) return "noBids";
  if (isClosestMode(auction)) {
    // A valid number existed, so the round had a winner who was later voided.
    const target = Number(auction.target_price || 0);
    const valid = mine.some((b) => !b.burned && Number(b.amount) > 0 && (!target || Number(b.amount) < target));
    return valid ? "unpaid" : "allCancelled";
  }
  // Highest bid: any bid makes a winner, so no winner here means it was voided.
  return "unpaid";
}

/**
 * One paid extra number in the wallet ledger. Since extras became
 * pay-per-submit, each one is a "bid_credits" charge whose notes read
 * "bid:<bid id>" (place_closest_bid); the old pre-bought credits table stays
 * empty for them, so admin counters must count these rows instead.
 */
export const isPaidExtraNumber = (tx) =>
  tx?.type === "bid_credits" &&
  String(tx.notes || "").startsWith("bid:") &&
  !["pending", "failed", "cancelled"].includes(tx.status);

/**
 * A voided round, from the member's side:
 *   "cancelled"  an admin cancelled it
 *   "noWinner"   the minimum number of participants was not reached
 * Everyone was refunded either way. null while the round is not voided.
 */
export function voidKind(auction) {
  if (auction?.status !== "voided" && auction?.status !== "voiding") return null;
  return auction.void_reason === "not_enough_participants" ? "noWinner" : "cancelled";
}

/** The status badge every auction card / page shows: { label, tone }. */
export function statusBadgeOf(t, status, auction) {
  const voided = voidKind(auction);
  if (voided === "cancelled") return { label: t.auction.statusCancelled, tone: "cancelled" };
  if (voided === "noWinner") return { label: t.auction.statusNoWinner, tone: "ended" };
  if (status === "live") return { label: t.auction.statusLive, tone: "live" };
  if (status === "open") return { label: t.auction.statusOpen, tone: "open" };
  return { label: t.auction.statusEnded, tone: "ended" };
}

/** Tailwind classes for a badge tone from statusBadgeOf. */
export const STATUS_TONE_CLS = {
  live: "theme-badge-live-soft",
  open: "theme-badge-open-soft",
  ended: "bg-muted text-muted-foreground border-border",
  cancelled: "bg-destructive/15 text-destructive border-destructive/30",
};

/** Ended, archived or voided (cancelled / no winner): nothing more happens in this round. */
export function isFinished(auction) {
  return effectiveStatus(auction) === "ended" || !!voidKind(auction);
}

/**
 * A member's result in one round of an auction: "won" | "lost" | "noWinner" |
 * "ongoing". A round before the auction's current one (it was relaunched)
 * is over, whatever the auction's status now: its result comes from its
 * auction_rounds row (`roundRecord`); a missing row reads as no winner.
 */
export function roundOutcome(auction, round, roundRecord, userId) {
  const current = Number(auction?.round || 1);
  if (Number(round || 1) < current) {
    if (roundRecord?.outcome === "won" && roundRecord.winner_id) {
      return roundRecord.winner_id === userId ? "won" : "lost";
    }
    return "noWinner";
  }
  if (voidKind(auction)) return "noWinner";
  if (effectiveStatus(auction) === "ended") {
    if (auction.winner_id) return auction.winner_id === userId ? "won" : "lost";
    return "noWinner";
  }
  return "ongoing";
}
