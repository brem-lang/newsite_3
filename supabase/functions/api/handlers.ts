/**
 * Server-only implementations of the app's backend operations
 * (ported from the original serverless functions).
 * Every handler runs with the service-role client after verifying the caller.
 */
import { supabaseAdmin } from "./client.ts";
import { createTestAuction, reconcileAuctionPayments, testModeStatus, stopTestAuctions, deleteTestData } from "./testmode.ts";
import { getParticipantFile } from "./participantfile.ts";
import { sendMail, SITE_URL, type MailResult } from "./mailer.ts";
import { allBlocks, MAX_BLOCKS, MAX_DESIGN_BYTES, renderEmail, type EmailDesign } from "./emailRender.ts";
import { alertDecision, alertNewTopup, tgConfigured, tgStatus, tgTest } from "./telegram.ts";
import { cancelCampaign, designAuctions, emailAudience, sendCampaign } from "./campaigns.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = any;
type Payload = Record<string, any>;
type Result = { data: Record<string, any>; status: number };
/** Per-request context from the entry point (anti-collusion checks). */
export type RequestContext = { ip?: string; userAgent?: string; emailConfirmed?: boolean };

const admin: any = supabaseAdmin;

const ok = (data: Row = { ok: true }): Result => ({ data, status: 200 });
const fail = (error: string, status = 400): Result => ({ data: { error }, status });


/** Run a write and raise when the database rejects it (never a silent success). */
async function mustWrite<T extends { error: unknown }>(q: PromiseLike<T>): Promise<T> {
  const res = await q;
  const err = res?.error as { message?: string } | null;
  if (err) throw new Error(err.message || "write_failed");
  return res;
}

const CAPS = ["join_auctions", "place_bids", "topup_wallet"] as const;
// The platform trades in US dollars (Stripe: 100 cents per dollar). Members
// top up in another currency (PHP, …) at the admin-set rate (see topup()).
const CURRENCY = "USD";
const CURRENCY_UNIT = 100;

/* ---------------------- top-up currencies, rates, quote -------------------- */

type TopupRate = {
  currency: string; rate: number | null; fee: number; min: number; max: number; enabled: boolean;
};

async function topupRate(currency: string): Promise<TopupRate | null> {
  const { data } = await admin.from("topup_rates").select("*").eq("currency", currency).maybeSingle();
  if (!data) return null;
  const rate = Number(data["rate_per_usd"]);
  return {
    currency: data["currency"],
    rate: Number.isFinite(rate) && rate > 0 ? rate : null,
    fee: Number(data["fee"] || 0),
    min: Number(data["min_amount"] || 0),
    max: Number(data["max_amount"] || 0),
    enabled: !!data["enabled"],
  };
}

// Rates are stored with 6 decimals (e.g. 58.25 PHP or 0.921500 EUR per $1).
const RATE_UNITS = 1_000_000;

/**
 * USD credit for a payment in another currency, in integer minor units so no
 * float rounding creeps in. Rule: the flat fee comes off first, then the rest
 * converts at the rate, rounded DOWN to the cent. Mirrored in src/lib/topup.js -
 * keep the two identical.
 */
function quoteTopup(paid: number, rate: number, fee: number) {
  const paidCents = Math.round(paid * 100);
  const feeCents = Math.round(fee * 100);
  const rateUnits = Math.round(rate * RATE_UNITS);
  const netCents = paidCents - feeCents;
  const usdCents = netCents > 0 && rateUnits > 0
    ? Number((BigInt(netCents) * BigInt(RATE_UNITS)) / BigInt(rateUnits))
    : 0;
  return { paid: paidCents / 100, fee: feeCents / 100, rate: rateUnits / RATE_UNITS, usd: usdCents / 100, usdCents };
}

const twoDecimals = (n: number) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6;
const usdText = (n: unknown) => `$${Number(n || 0).toFixed(2)}`;
const moneyText = (n: unknown, currency: string) =>
  `${currency} ${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** One line describing a top-up, for notifications and emails. */
function topupSummary(txn: Row) {
  const ref = txn["reference_code"] || "-";
  const cur = txn["paid_currency"];
  if (!cur || cur === CURRENCY) return `${usdText(txn["amount"])} (ref ${ref})`;
  const fee = Number(txn["fee_amount"] || 0);
  return `${moneyText(txn["paid_amount"], cur)} paid${fee > 0 ? `, ${moneyText(fee, cur)} fee` : ""}, ` +
    `at ${cur} ${Number(txn["fx_rate"])} per $1 = ${usdText(txn["amount"])} credited (ref ${ref})`;
}

function permissionState(user: Row, cap: string) {
  const value = (user?.permissions || {})[cap];
  return value === "allow" || value === "deny" ? value : "inherit";
}
/** Staff accounts work in /admin and never play (see guard_staff_participation). */
const isStaff = (user: Row) => user["account_type"] === "staff" || user["role"] === "admin";
const isDenied = (user: Row, cap: string) => permissionState(user, cap) === "deny";
const isAllowed = (user: Row, cap: string) => permissionState(user, cap) === "allow";

/** Public-safe name: first initial + last initial (e.g. "A.S."). */
function publicDisplayName(p: Row): string {
  const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : "");
  const first = String(p["first_name"] || "").trim();
  const last = String(p["last_name"] || "").trim();
  if (first || last) {
    const l = last ? ` ${last[0]!.toUpperCase()}.` : "";
    return first ? `${cap(first)}${l}` : `${cap(last)}`;
  }
  const full = String(p["full_name"] || "").trim();
  if (full) {
    const parts = full.split(/\s+/);
    if (parts.length === 1) return cap(parts[0]!);
    return `${cap(parts[0]!)} ${parts[parts.length - 1]![0]!.toUpperCase()}.`;
  }
  const email = String(p["email"] || "");
  return email ? cap(email.split("@")[0]!) : "Bidder";
}



async function getRow(table: string, id: string) {
  const { data } = await admin.from(table).select("*").eq("id", id).maybeSingle();
  return data as Row | null;
}

async function getUser(userId: string): Promise<Row | null> {
  const profile = await getRow("profiles", userId);
  if (!profile) return null;
  const { data: roles } = await admin.from("user_roles").select("role").eq("user_id", userId);
  const role = (roles || []).some((r: Row) => r.role === "admin") ? "admin" : "user";
  return { ...profile, role, is_verified: profile["verification_status"] === "verified" };
}

async function getConfirmedBalance(userId: string) {
  // Authoritative total: summed in SQL over every transaction, never a page of them.
  const { data: exact, error } = await admin.rpc("wallet_confirmed_balance", { _user_id: userId });
  if (!error && exact !== null && exact !== undefined) return Math.round(Number(exact) * 100) / 100;

  const { data } = await admin
    .from("wallet_transactions")
    .select("amount, status")
    .eq("user_id", userId)
    .limit(50000);
  const sum = (data || [])
    .filter((t: Row) => t.status !== "pending" && t.status !== "failed")
    .reduce((acc: number, t: Row) => acc + Number(t.amount || 0), 0);
  return Math.round(sum * 100) / 100;
}

/**
 * Spendable balance: wallet total minus funds currently reserved (escrow holds)
 * on live rounds and on wins awaiting payment.
 */
async function availableBalance(userId: string) {
  try {
    const { data } = await admin.rpc("available_balance", { _user_id: userId });
    if (data !== null && data !== undefined) return Number(data);
  } catch {
    /* fall back to the raw wallet balance */
  }
  return getConfirmedBalance(userId);
}

async function notify(values: Row) {
  try {
    await admin.from("notifications").insert({ channel: "inapp", status: "sent", read: false, ...values });
  } catch {
    /* never block the main action on a failed alert */
  }
}

/**
 * Sends an email through the cPanel SMTP mailbox (mailer.ts) and logs it as an
 * email-channel notification with the real outcome: "sent", "failed", or
 * "pending" when SMTP isn't configured yet. Never throws.
 */
async function emailUser(to: string | null | undefined, subject: string, body: string): Promise<MailResult | null> {
  if (!to) return null;
  const res = await sendMail(to, subject, body);
  const status = res.ok ? "sent" : res.error === "smtp_not_configured" ? "pending" : "failed";
  await notify({ recipient: to, title: subject, body, channel: "email", status, read: true });
  if (!res.ok && status === "failed") console.error(`email to ${to} failed: ${res.error}`);
  return res;
}

/* ---------------------------- bid observability ------------------------- */

/**
 * Append-only audit trail for every bid/join/settlement attempt.
 * Never throws: monitoring must not break the action it records.
 */
async function logBidEvent(values: Row) {
  try {
    await admin.from("bid_events").insert({ severity: "info", ...values });
  } catch {
    /* observability is best-effort */
  }
}

/** Append-only admin audit entry. Never throws. */
async function logAdminAction(
  actor: Row,
  action: string,
  targetType: string,
  targetId: string,
  details?: string,
) {
  try {
    await admin.from("activity_logs").insert({
      actor_id: actor?.["id"] || null,
      actor_name: actor?.["full_name"] || actor?.["email"] || null,
      action,
      target_type: targetType,
      target_id: targetId,
      details: details ?? null,
    });
  } catch {
    /* observability is best-effort */
  }
}

/* ------------------------------ lifecycle ------------------------------ */
/*
 * open -> live -> ended -> (relaunch) open as the next round | archived
 *                       \-> voided -> (relaunch) open | archived
 * Every transition writes one activity_logs entry named after its event
 * (auction.started / ended / voided / relaunched / archived, queue.empty).
 * source "admin" = a staff member did it (actor recorded), "system" = the
 * clock / tick did it. Nothing ever moves an ended auction by itself.
 */

type Source = "admin" | "system";

async function logLifecycle(
  event: string,
  a: Row,
  source: Source,
  actor: Row = null,
  details: Record<string, unknown> = {},
) {
  try {
    await admin.from("activity_logs").insert({
      action: event,
      source,
      actor_id: source === "admin" ? actor?.["id"] || null : null,
      actor_name: source === "admin" ? actor?.["full_name"] || actor?.["email"] || null : "System",
      target_type: a ? "auction" : null,
      target_id: a ? String(a["id"]) : null,
      details: JSON.stringify({ title: a?.["title"] ?? null, round: a ? Number(a["round"] || 1) : null, ...details }),
    });
  } catch {
    /* observability is best-effort */
  }
}

/** Keeps a finished round's result, so relaunching the row never loses it. */
async function recordRound(a: Row, outcome: "won" | "no_winner" | "voided", extra: Row = {}) {
  try {
    await admin.from("auction_rounds").upsert(
      {
        auction_id: a["id"],
        round: Number(a["round"] || 1),
        outcome,
        winner_id: outcome === "won" ? a["winner_id"] || null : null,
        winner_name: outcome === "won" ? a["winner_name"] || null : null,
        final_price: Number(a["current_price"] || 0),
        start_time: a["start_time"] || null,
        end_time: a["end_time"] || null,
        ended_at: new Date().toISOString(),
        subscriber_count: (a["subscriber_ids"] || []).length,
        ...extra,
      },
      { onConflict: "auction_id,round", ignoreDuplicates: true },
    );
  } catch {
    /* history is best-effort; the round's bids and payments are kept anyway */
  }
}

/** Ended by the tick more than 2 minutes after its end time: the server was down. */
function isRecoveryEnd(a: Row, source: Source) {
  if (source !== "system" || !a?.["end_time"]) return false;
  return Date.now() - new Date(a["end_time"]).getTime() > 2 * 60_000;
}


/** Maps a handler result into an audit outcome + severity. */
function classify(reason: string | null): { outcome: string; severity: string } {
  if (!reason) return { outcome: "accepted", severity: "info" };
  const expected = [
    "not_live",
    "not_subscribed",
    "Auction ended",
    "tooLow",
    "seats_full",
    "already_joined",
    "duplicate_own",
    "number_burned",
    
    "quota_reached",
    "rate_limited",
    "participation_limit_reached",
    "daily_limit_reached",
    "cooldown",
    "too_many_per_request",
    "waiting_for_others",
    "extra_bids_disabled",
    "invalid_count",
    "out_of_range",
    "bad_step",
    "permission_denied",
    "verification_pending",
    "account_suspended",
    "not_found",
    "Invalid request",
  ];
  // A wallet that cannot cover an entry fee, a bid fee, a bid or extra credits
  // is normal user behaviour, not a system anomaly.
  const isExpected =
    expected.some((e) => reason === e || reason.startsWith(e)) ||
    reason.startsWith("insufficient_balance") ||
    reason.startsWith("insufficient_funds");
  return { outcome: "rejected", severity: isExpected ? "warning" : "error" };
}

/* --------------------------- auction lifecycle -------------------------- */

/**
 * Brings a single auction row in line with the clock:
 * open -> live when its scheduled start passed or all seats sold,
 * live -> ended (charging the winner) once end_time passed.
 * Returns the up-to-date row.
 */
/**
 * Participant target that CLOSES a round. Reaching it ends the auction; it is
 * never a gate for starting one.
 */
function closeQuota(a: Row): number {
  // There is no maximum: the configured number is only the MINIMUM target that
  // must be reached before an expired timer can close the round.
  return Number(a["min_participants"] || 0) || Number(a["max_subscribers"] || 0);
}

/**
 * Players who count toward the minimum. Closest to Price: only players with at
 * least one valid (not cancelled) number; idle joiners never count. Other
 * modes: everyone who joined.
 */
async function activeParticipants(a: Row): Promise<number> {
  if (!isClosest(a)) return a["subscriber_ids"]?.length || 0;
  const { data: active } = await admin.rpc("open_numbers_active_count", { _auction_id: a["id"] });
  return Number(active || 0);
}

// Kept short so it fits the notification bell; the auction page shows the
// full explanation (and the admin's note) from auctions.void_reason/void_note.
const VOID_COPY: Record<string, { title: string; what: string }> = {
  not_enough_participants: { title: "No winner this round", what: "had no winner" },
  cancelled_by_admin: { title: "Auction cancelled", what: "was cancelled" },
};

/**
 * Ends a round with NO winner and refunds everything paid into it (entry fee,
 * per-number fees, extra numbers including cancelled ones). The claim
 * (status -> voiding) is atomic, so only one caller refunds; any other caller
 * gets null. Used by the restart cap, an admin "End now" below the minimum,
 * and an admin cancel.
 */
async function voidRoundWithRefund(
  a: Row,
  opts: {
    reason: string;
    source: Source;
    actor?: Row;
    endTime?: string;
    fromStatuses?: string[];
    event?: string;
    details?: Row;
  },
): Promise<Row | null> {
  const reason = VOID_COPY[opts.reason] ? opts.reason : "cancelled_by_admin";
  const note = String(opts.details?.["note"] ?? "").trim().slice(0, 300) || null;
  let claim = admin
    .from("auctions")
    .update({ status: "voiding", void_reason: reason, void_note: note, voided_at: new Date().toISOString() })
    .eq("id", a["id"])
    .in("status", opts.fromStatuses || ["live"]);
  if (opts.endTime) claim = claim.eq("end_time", opts.endTime);
  const { data: claimed } = await claim.select("id");
  if (!claimed?.length) return null;

  const { data: res } = await admin.rpc("void_auction_refund", {
    _auction_id: a["id"],
    _reason: opts.reason,
  });
  const copy = VOID_COPY[reason];
  for (const uid of (a["subscriber_ids"] || []) as string[]) {
    await notify({
      user_id: uid,
      title: copy.title,
      body: `"${a["title"]}" ${copy.what}. Your fees were refunded. Tap for details.`,
      type: "announcement",
      auction_id: a["id"],
    });
  }
  await releaseHolds(a, null);
  await logBidEvent({
    auction_id: a["id"],
    user_id: null,
    event: "void",
    outcome: "voided",
    reason: opts.event || opts.reason,
    mode: a["mode"] || "highest",
    round: Number(a["round"] || 1),
    severity: "warning",
    details: { ...(opts.details || {}), refund: res ?? null },
  });
  await recordRound(a, "voided");
  await logLifecycle("auction.voided", a, opts.source, opts.actor ?? null, {
    reason: opts.reason,
    ...(opts.details || {}),
    refund: res ?? null,
  });
  return (res as Row) ?? { ok: true };
}

async function ensureAuctionState(a: Row): Promise<Row> {
  if (!a || ["ended", "voided", "voiding", "archived"].includes(a["status"])) return a;

  const now = new Date();

  // A scheduled round goes live only at its scheduled time (early joiners
  // wait). An unscheduled round goes live as soon as the first participant
  // joins — no waiting for a quota of participants.
  const scheduled = a["scheduled_start_time"] ? new Date(a["scheduled_start_time"]) : null;
  if (
    a["status"] === "open" &&
    !a["start_time"] &&
    (scheduled ? now >= scheduled : (a["subscriber_ids"]?.length || 0) >= 1) &&
    !(await inMaintenance())
  ) {
    const patch = {
      status: "live",
      start_time: now.toISOString(),
      end_time: new Date(now.getTime() + Number(a["duration_minutes"]) * 60000).toISOString(),
    };
    // Conditional: only the request that still sees "open" starts the clock,
    // so parallel syncs cannot reset an already-running timer.
    const { data: started } = await admin
      .from("auctions")
      .update(patch)
      .eq("id", a["id"])
      .eq("status", "open")
      .is("start_time", null)
      .select("id");
    if (!started?.length) {
      a = (await getRow("auctions", a["id"])) || a;
    } else {
      a = { ...a, ...patch };
      // No admin click: the schedule hit or the first participant joined.
      await logLifecycle("auction.started", a, "system", null, {
        trigger: scheduled ? "schedule" : "first_join",
      });
    }
  }


  // A live round closes ONLY when both conditions hold: the clock ran out AND
  // every seat (participant target) is taken. If the clock runs out while seats
  // are still open, the timer restarts for another full duration.
  if (a["status"] === "live" && a["start_time"] && a["duration_minutes"]) {
    const durationMs = Number(a["duration_minutes"]) * 60000;
    const quota = closeQuota(a);

    // Missing end_time (edited duration / reopened round): derive it.
    if (!a["end_time"]) {
      const expected = new Date(new Date(a["start_time"]).getTime() + durationMs).toISOString();
      await admin.from("auctions").update({ end_time: expected }).eq("id", a["id"]);
      a = { ...a, end_time: expected };
    }

    const timeUp = now >= new Date(a["end_time"]);
    if (timeUp) {
      // Maintenance stops the clocks. Turning it off moves every end time in the
      // same transaction, so an end time read before that is checked once more.
      if (await inMaintenance()) return a;
      const fresh = await getRow("auctions", a["id"]);
      if (!fresh) return a;
      if (fresh["status"] !== "live" || new Date(fresh["end_time"]).getTime() !== new Date(a["end_time"]).getTime()) return fresh;
    }
    // Closest to Price: only players with at least one valid number count as
    // active; idle joiners never count toward the minimum.
    const joined = timeUp && quota > 0 ? await activeParticipants(a) : 0;
    const seatsFull = quota > 0 ? joined >= quota : true;
    if (timeUp && seatsFull) {
      return settleAuction(a);
    }
    if (timeUp && !seatsFull) {
      const maxRestarts = Number(a["max_restarts"] ?? 3);
      const nextCount = Number(a["restart_count"] || 0) + 1;

      // A round can only restart a limited number of times. Once the cap is
      // reached the round is voided and every participant is refunded once.
      if (maxRestarts > 0 && nextCount > maxRestarts) {
        await voidRoundWithRefund(a, {
          reason: "not_enough_participants",
          source: "system",
          endTime: String(a["end_time"]),
          event: "restart_cap_reached",
          details: { restarts: nextCount, max_restarts: maxRestarts },
        });
        return (await getRow("auctions", a["id"])) || { ...a, status: "voided" };
      }

      const patch = {
        start_time: now.toISOString(),
        end_time: new Date(now.getTime() + durationMs).toISOString(),
        restart_count: nextCount,
      };
      // Only restart from the exact expired end_time we observed, so parallel
      // syncs restart the round once instead of stacking extra durations.
      const { data: restarted } = await admin
        .from("auctions")
        .update(patch)
        .eq("id", a["id"])
        .eq("status", "live")
        .eq("end_time", a["end_time"])
        .select("id");
      a = restarted?.length ? { ...a, ...patch } : (await getRow("auctions", a["id"])) || a;
    }

  }

  return a;
}


const isClosest = (a: Row) => a?.["mode"] === "closest";

/**
 * Pays back everything each player put into the current round (entry fee,
 * per-number or per-bid fees, extra numbers or bids) and tells every player.
 * Idempotent: refund_auction_round only pays what is still unrefunded.
 */
async function refundRound(a: Row, reason: string, message: string): Promise<Row> {
  const { data: refund, error: refundError } = await admin.rpc("refund_auction_round", {
    _auction_id: a["id"],
    _reason: reason,
  });
  const res = (refund as Row) ?? { ok: false, error: refundError?.message || "refund_failed" };
  for (const uid of (a["subscriber_ids"] || []) as string[]) {
    await notify({
      user_id: uid,
      title: "No winner this round",
      body: message,
      type: "announcement",
      auction_id: a["id"],
    });
  }
  return res;
}

/**
 * Escrow: money committed by a live bid is only ever RESERVED, never debited.
 * When a round closes, every hold is released except the winner's, which stays
 * reserved for the payment retry window and is freed automatically afterwards.
 */
async function releaseHolds(a: Row, winnerId: string | null) {
  try {
    const { data } = await admin.rpc("release_auction_holds", {
      _auction_id: a["id"],
      _round: Number(a["round"] || 1),
      _winner_id: winnerId,
      _retry_minutes: Number(a["hold_retry_minutes"] ?? 1440),
    });
    return data ?? null;
  } catch {
    return null;
  }
}

/** Frees one user's reserved funds for a round (payment settled or voided). */
async function releaseUserHold(auctionId: string, round: number, userId: string, reason: string) {
  try {
    await admin
      .from("bid_holds")
      .update({ status: "released", released_at: new Date().toISOString(), reason })
      .eq("auction_id", auctionId)
      .eq("round", round)
      .eq("user_id", userId)
      .eq("status", "held");
  } catch {
    /* hold bookkeeping must never break the money action */
  }
}

/**
 * Closest to Price winner: the HIGHEST unique (never cancelled) number of the
 * current round below the selling price. Cancelled numbers never win; when no
 * unique number exists the round has no winner and is fully refunded. The
 * number only decides who wins: the winner pays the selling price.
 */
async function closestWinner(a: Row): Promise<{ userId: string; amount: number } | null> {
  const { data, error } = await admin.rpc("open_numbers_winner", { _auction_id: a["id"] });
  if (error) throw new Error(`open_numbers_winner: ${error.message}`);
  const row = (Array.isArray(data) ? data[0] : data) as Row | null;
  if (!row || !row["user_id"]) return null;
  return { userId: String(row["user_id"]), amount: Number(row["amount"]) };
}

/** The "you won" sentence: names the winning number and what is due. */
function winText(a: Row, winningNumber: number | null, due: number): string {
  const money = (n: number) => `$${Number(n || 0).toFixed(2)}`;
  if (isClosest(a) && winningNumber !== null) {
    return `You won "${a["title"]}"! Your number ${money(winningNumber)} was the highest unique number. ` +
      `You pay the selling price of ${money(due)}.`;
  }
  return `You won "${a["title"]}" with a winning bid of ${money(due)}.`;
}

/**
 * Records the win as an unpaid payment request with a unique link. Idempotent:
 * one row per (auction, round, winner), so repeated settlement attempts or a
 * runner-up promotion never create duplicates or double-bill anyone.
 */
async function ensureWinnerPayment(a: Row, userId: string, amount: number): Promise<Row | null> {
  const round = Number(a["round"] || 1);
  const { data: existing } = await admin
    .from("winner_payments")
    .select("*")
    .eq("auction_id", a["id"])
    .eq("round", round)
    .eq("user_id", userId)
    .limit(1);
  const found = (existing || [])[0] as Row | undefined;
  if (found) return found;

  const { data: created } = await admin
    .from("winner_payments")
    .insert({ auction_id: a["id"], user_id: userId, round, amount, status: "pending" })
    .select("*")
    .limit(1);
  const row = (created || [])[0] as Row | undefined;
  if (row) return row;

  // Unique-constraint race: another settlement path created it first.
  const { data: raced } = await admin
    .from("winner_payments")
    .select("*")
    .eq("auction_id", a["id"])
    .eq("round", round)
    .eq("user_id", userId)
    .limit(1);
  return ((raced || [])[0] as Row | undefined) || null;
}

/**
 * Ends a live auction whose time is up and records the winner's payment request.
 * The winner's wallet is never debited — payment is collected manually through a
 * unique link. Settlement is claimed atomically (live -> ended in one conditional
 * UPDATE) so concurrent clock syncs can never settle the same round twice.
 */

async function settleAuction(a: Row, source: Source = "system", actor: Row = null): Promise<Row> {
  // Judged before the claim: a late end means the tick missed the end time.
  const recovered = isRecoveryEnd(a, source);
  const { data: claimed } = await admin
    .from("auctions")
    .update({ status: "ended" })
    .eq("id", a["id"])
    .eq("status", "live")
    .eq("round", Number(a["round"] || 1))
    .select("id");
  if (!claimed?.length) {
    // Another request already settled this round: return the settled row.
    return (await getRow("auctions", a["id"])) || { ...a, status: "ended" };
  }

  // Re-read after claiming: a bid may have landed between the read that
  // triggered settlement and the claim, so the winner must come from the
  // committed row, not the stale snapshot.
  a = (await getRow("auctions", a["id"])) || a;

  let winnerId = a["highest_bidder_id"] || null;
  let closestAmount: number | null = null;
  if (isClosest(a)) {
    const w = await closestWinner(a);
    winnerId = w?.userId || null;
    closestAmount = w?.amount ?? null;
  }
  const patch: Row = { status: "ended", winner_id: winnerId };
  let paymentId: string | null = null;
  if (closestAmount !== null) patch["current_price"] = closestAmount;
  if (isClosest(a)) patch["highest_bidder_id"] = winnerId;

  if (winnerId) {
    // Closest to Price: the winning number only decides who wins; the winner
    // pays the selling price. Highest bid: the winner pays their bid.
    const dueAmount = isClosest(a) ? Number(a["target_price"] || 0) : Number(a["current_price"] || 0);

    // Winners are NEVER charged from their wallet. The win is recorded as unpaid
    // with a unique payment link the winner can settle later (or manually with
    // the team). `paid` only turns true once an admin marks it paid.
    const payment = await ensureWinnerPayment(a, winnerId, dueAmount);
    paymentId = payment?.["id"] ? String(payment["id"]) : null;
    patch["paid"] = payment?.["status"] === "paid";
    patch["winner_notified"] = true;

    const link = payment?.["token"] ? `/pay/${payment["token"]}` : null;
    const text = winText(a, closestAmount, Number(payment?.["amount"] ?? dueAmount)) +
      (link ? ` Complete your payment here: ${link}` : "");
    await notify({
      user_id: winnerId,
      title: "You won the auction! 🎉",
      body: text,
      type: "announcement",
      auction_id: a["id"],
    });
    const winner = await getRow("profiles", winnerId);
    patch["winner_name"] =
      winner?.["full_name"] || (winner?.["email"] ? String(winner["email"]).split("@")[0] : "Winner");
    await emailUser(winner?.["email"], "You won the auction! 🎉", text);
  } else {
    patch["winner_name"] = null;
  }


  await mustWrite(admin.from("auctions").update(patch).eq("id", a["id"]));

  // No winner, in either mode (Closest to Price: no unique number; Highest bid:
  // no bids): everyone gets back everything they paid into this round (entry
  // fee, extra numbers or bids, cancelled numbers). Idempotent.
  let noWinnerRefund: Row = null;
  if (!winnerId) {
    noWinnerRefund = await refundRound(
      a,
      "no_winner",
      isClosest(a)
        ? `"${a["title"]}" ended without a unique number, so there is no winner. Your entry fee and every number fee were refunded to your wallet.`
        : `"${a["title"]}" ended without any bids, so there is no winner. Your entry fee and any fees you paid were refunded to your wallet.`,
    );
  }

  // Escrow settlement: losers are freed at once, the winner's funds stay
  // reserved for the payment retry window.
  const holds = await releaseHolds(a, winnerId);

  await logBidEvent({
    auction_id: a["id"],
    user_id: winnerId,
    event: "settle",
    outcome: winnerId ? "settled" : "settled_no_winner",
    reason: winnerId ? null : "no_valid_bids",
    mode: a["mode"] || "ascending",
    amount: closestAmount !== null ? closestAmount : Number(a["current_price"] || 0),
    price_before: Number(a["current_price"] || 0),
    price_after: Number(patch["current_price"] ?? a["current_price"] ?? 0),
    round: Number(a["round"] || 1),
    // Wins are invoiced manually, so an unpaid settlement is the normal path;
    // only a missing payment request is an anomaly worth flagging.
    severity:
      (winnerId && !paymentId) || (noWinnerRefund && noWinnerRefund["ok"] === false) ? "warning" : "info",
    details: {
      paid: patch["paid"] ?? null,
      payment_id: paymentId,
      title: a["title"] || null,
      holds,
      ...(noWinnerRefund ? { refund: noWinnerRefund } : {}),
    },
  });

  const settled = { ...a, ...patch };
  await recordRound(settled, winnerId ? "won" : "no_winner", { payment_id: paymentId, recovered });
  await logLifecycle("auction.ended", settled, source, actor, {
    winner_id: winnerId,
    winner_name: patch["winner_name"] ?? null,
    final_price: Number(settled["current_price"] || 0),
    ...(recovered ? { recovered: true, end_time: a["end_time"] } : {}),
  });

  return settled;
}

/** Any signed-in viewer can nudge one auction's clock forward. */
async function syncAuction(_user: Row, body: Payload) {
  const auctionId = body["auction_id"];
  if (!auctionId) return fail("Missing auction_id");
  const a = await getRow("auctions", auctionId);
  if (!a) return fail("not_found", 404);
  const next = await ensureAuctionState(a);
  return ok({ status: next["status"], end_time: next["end_time"] || null });

}

/* ------------------------------- members ------------------------------- */


async function joinAuction(user: Row, body: Payload) {
  if (isStaff(user)) return fail("staff_cannot_participate", 403);
  if (user["paused"]) return fail("account_suspended", 403);
  const auctionId = body["auction_id"];
  if (!auctionId) return fail("Missing auction_id");
  if (isDenied(user, "join_auctions")) return fail("permission_denied", 403);
  if (!user["is_verified"] && !isAllowed(user, "join_auctions")) {
    return fail("verification_pending", 403);
  }

  const a = await ensureAuctionState(await getRow("auctions", auctionId));
  if (!a) return fail("not_found", 404);
  if (["ended", "archived", "voided", "voiding"].includes(a["status"])) return fail("Auction ended");


  // Seat + entry fee are taken atomically in Postgres (row lock inside the
  // A cancelled, voided or already-closed auction must never take an entry fee.
  const joinable = ["open", "live", "running", "active", "scheduled"];
  if (!joinable.includes(String(a["status"] || ""))) return fail("auction_not_joinable", 409);

  // function), so two simultaneous joins can never oversell a seat or leave a
  // charged fee without a seat.
  const { data, error } = await admin.rpc("join_auction_atomic", {
    _auction_id: auctionId,
    _user_id: user["id"],
  });
  if (error) return fail(error.message || "join_failed");
  const res = (data || {}) as Row;
  if (!res["ok"]) return fail(String(res["error"] || "join_failed"));
  return ok({ ok: true, status: res["status"] || a["status"] });
}

/**
 * Participation-limit refusals as "code:detail" strings the bid panel reads.
 * Null when the answer is not one of them.
 */
function participationError(res: Row): string | null {
  switch (res["error"]) {
    case "participation_limit_reached":
      return `participation_limit_reached:${res["limit"] || 0}:${res["used"] || 0}`;
    case "daily_limit_reached":
      return `daily_limit_reached:${res["limit"] || 0}:${res["used"] || 0}`;
    case "cooldown":
      return `cooldown:${res["retry_after"] || 1}:${res["seconds"] || 0}`;
    case "too_many_per_request":
      return `too_many_per_request:${res["max"] || 1}`;
    default:
      return null;
  }
}

/** Several Closest to Price in one request: notify cancelled owners, report each. */
async function closestBatchResult(user: Row, a: Row, raw: Row, amounts: number[]) {
  const results = (Array.isArray(raw["results"]) ? raw["results"] : []) as Row[];
  for (const r of results) {
    const loser = r["burned_user_id"] ? String(r["burned_user_id"]) : null;
    if (r["ok"] && loser && loser !== user["id"]) {
      await notify({
        user_id: loser,
        title: "Your number was cancelled",
        body: `Someone else picked $${Number(r["amount"] || 0).toFixed(2)} in "${a["title"]}", so that number is cancelled for both of you. Pick another number while the round is open.`,
        type: "warning",
        auction_id: a["id"],
      });
    }
  }
  if (!raw["ok"]) {
    const first = results[0] || {};
    return fail(participationError(first) || String(raw["error"] || first["error"] || "bid_failed"));
  }
  const last = (raw["last"] || {}) as Row;
  return ok({
    ok: true,
    batch: true,
    accepted: Number(raw["accepted"] || 0),
    requested: amounts.length,
    // Why the rest stopped, when not all were recorded.
    stopped: raw["error"] || null,
    results: results.map((r) => ({
      amount: Number(r["amount"] ?? r["requested"] ?? 0),
      ok: !!r["ok"],
      burned: !!r["burned"],
      fee: Number(r["fee"] || 0),
      error: r["ok"] ? null : String(r["error"] || "bid_failed"),
    })),
    fee: results.reduce((sum, r) => sum + (r["ok"] ? Number(r["fee"] || 0) : 0), 0),
    burned: results.some((r) => r["ok"] && r["burned"]),
    used: Number(last["used"] || 0),
    quota: Number(last["quota"] || 0),
  });
}

async function placeBid(user: Row, body: Payload) {
  if (isStaff(user)) return fail("staff_cannot_participate", 403);
  if (user["paused"]) return fail("account_suspended", 403);
  const auctionId = body["auction_id"];
  // One number ("amount") or several ("amounts"); how many one request may
  // carry is the auction's max_submissions_per_request, checked in Postgres.
  const rawAmounts = Array.isArray(body["amounts"]) ? (body["amounts"] as unknown[]) : [body["amount"]];
  const amounts = rawAmounts.map((v) => Number(v));
  const amount = amounts[0];
  // Client-supplied idempotency key: a retried or double-tapped submit with the
  // same key is recorded once and returns the original outcome.
  const requestId = body["client_request_id"] ? String(body["client_request_id"]).slice(0, 64) : null;
  if (!auctionId || !amounts.length || amounts.length > 50 || amounts.some((n) => !Number.isFinite(n) || n <= 0)) {
    return fail("Invalid request");
  }
  if (isDenied(user, "place_bids")) return fail("permission_denied", 403);
  if (!user["is_verified"] && !isAllowed(user, "place_bids")) {
    return fail("verification_pending", 403);
  }

  const a = await ensureAuctionState(await getRow("auctions", auctionId));
  if (!a) return fail("not_found", 404);
  if (["ended", "archived", "voided", "voiding"].includes(a["status"])) return fail("Auction ended");

  if (a["status"] !== "live" || !a["end_time"]) return fail("not_live");
  if (Date.now() >= new Date(a["end_time"]).getTime()) return fail("Auction ended");
  if (!(a["subscriber_ids"] || []).includes(user["id"])) return fail("not_subscribed");

  // No wallet gate on the bid amount itself, in either mode: a bid is a promise,
  // not a payment. The winner pays afterwards through their payment link. Money
  // is only ever needed for a per-bid fee or for buying extra bids, and that is
  // checked inside the database functions below.



  // Sealed "closest to the price" mode: numbers are unique, duplicates burn.
  if (isClosest(a)) {
    // Participation limits (per auction, per day, per request, cooldown) are
    // checked first, under the same locks, before any number or fee is taken.
    const { data, error } = await admin.rpc("place_closest_bids", {
      _auction_id: auctionId,
      _user_id: user["id"],
      _amounts: amounts,
      _client_request_id: requestId,
    });
    if (error) return fail(error.message || "bid_failed");
    const raw = (data || {}) as Row;
    const limitError = participationError(raw);
    if (limitError) return fail(limitError);
    if (raw["batch"]) return closestBatchResult(user, a, raw, amounts);
    const res = raw;
    if (!res["ok"]) {
      if (res["error"] === "rate_limited") {
        return fail(`rate_limited:${res["limit"] || 0}:${res["window_minutes"] || 0}:${res["retry_after"] || 0}`);
      }
      if (res["error"] === "quota_reached") {
        return fail(`quota_reached:${res["quota"] || 0}:${res["used"] || 0}:${res["extra_price"] || 0}`);
      }
      if (res["error"] === "insufficient_funds_for_fee") {
        return fail(`insufficient_funds_for_fee:${res["balance"] || 0}:${res["fee"] || 0}`);
      }
      return fail(String(res["error"] || "bid_failed"));
    }
    // The player whose number was just matched loses it too: tell them.
    const loser = res["burned_user_id"] ? String(res["burned_user_id"]) : null;
    if (loser && loser !== user["id"]) {
      await notify({
        user_id: loser,
        title: "Your number was cancelled",
        body: `Someone else picked $${Number(res["amount"] || amount).toFixed(2)} in "${a["title"]}", so that number is cancelled for both of you. Pick another number while the round is open.`,
        type: "warning",
        auction_id: auctionId,
      });
    }
    return ok({
      ok: true,
      burned: !!res["burned"],
      duplicate: !!res["duplicate"],
      fee: Number(res["fee"] || 0),
      used: Number(res["used"] || 0),
      quota: Number(res["quota"] || 0),
    });
  }

  // Ascending mode: one locked database round-trip validates status, seats,
  // balance and the minimum next bid, then writes the bid + price together.
  // This is what keeps simultaneous bids from both "winning" or from moving
  // the price backwards.
  if (amounts.length > 1) return fail("too_many_per_request:1");
  const { data: ascData, error: ascError } = await admin.rpc("place_ascending_bid_limited", {
    _auction_id: auctionId,
    _user_id: user["id"],
    _amount: amount,
    _client_request_id: requestId,
  });
  if (ascError) return fail(ascError.message || "bid_failed");
  const asc = (ascData || {}) as Row;
  const ascLimit = participationError(asc);
  if (ascLimit) return fail(ascLimit);
  if (!asc["ok"]) {
    if (asc["error"] === "rate_limited") {
      return fail(`rate_limited:${asc["limit"] || 0}:${asc["window_minutes"] || 0}:${asc["retry_after"] || 0}`);
    }
    if (asc["error"] === "insufficient_funds_for_fee") {
      return fail(`insufficient_funds_for_fee:${asc["balance"] || 0}:${asc["fee"] || 0}`);
    }
    if (asc["error"] === "quota_reached") {
      return fail(`quota_reached:${asc["quota"] || 0}:${asc["used"] || 0}:${asc["extra_price"] || 0}`);
    }

    return fail(String(asc["error"] || "bid_failed"));
  }

  const prevBidder = asc["prev_bidder"];
  if (prevBidder && prevBidder !== user["id"]) {
    await notify({
      user_id: prevBidder as string,
      title: "OUTBID",
      body: a["title"] || "",
      type: "warning",
      auction_id: auctionId,
    });
  }
  return ok({
    ok: true,
    current_price: Number(asc["current_price"] ?? amount),
    duplicate: !!asc["duplicate"],
    // Anti-sniping: a last-second bid pushes the deadline forward.
    extended: !!asc["extended"],
    end_time: asc["end_time"] || a["end_time"] || null,
    held: Number(asc["held"] || 0),
  });
}

/**
 * Sealed-mode read: burned numbers (public) plus the caller's own numbers.
 * Never returns other users' active numbers.
 */
async function auctionBidState(user: Row, body: Payload) {
  const auctionId = body["auction_id"];
  if (!auctionId) return fail("Missing auction_id");
  const a = await getRow("auctions", auctionId);
  if (!a) return fail("not_found", 404);
  const round = Number(a["round"] || 1);
  const { data } = await admin
    .from("bids")
    .select("user_id, amount, burned, created_date")
    .eq("auction_id", auctionId)
    .eq("round", round)
    .eq("archived", false)
    .limit(2000);
  const rows = (data || []) as Row[];
  const burned = [...new Set(rows.filter((r) => r.burned).map((r) => Number(r.amount)))].sort((x, y) => x - y);
  const mine = rows
    .filter((r) => r.user_id === user["id"])
    .map((r) => ({ amount: Number(r.amount), burned: !!r.burned, created_date: r.created_date }))
    .sort((x, y) => y.amount - x.amount);
  const ended = a["status"] === "ended" || a["status"] === "archived";
  // Extra numbers the caller bought for this round on top of the free quota.
  const { data: creditRow } = await admin
    .from("bid_credits")
    .select("credits")
    .eq("auction_id", auctionId)
    .eq("user_id", user["id"])
    .eq("round", round)
    .maybeSingle();
  const { data: rate } = await admin.rpc("bid_rate_status", {
    _auction_id: auctionId,
    _user_id: user["id"],
  });
  // Fair participation limits for this player (per auction, per day, cooldown).
  const { data: participation } = await admin.rpc("participation_status", {
    _auction_id: auctionId,
    _user_id: user["id"],
  });
  // Size of the number pool: every whole currency unit holds exactly 100 numbers
  // (cent granularity), independent of bid_increment. The clock shortens as the
  // free pool empties, so the UI shows how much of it is left.
  // Valid numbers run from $0.01 to one cent below the price.
  const totalNumbers = Math.max(Math.round(Number(a["target_price"] || 0) * 100) - 1, 0);
  // Counted in the database so a busy round is never under-reported by the
  // row limit above.
  const { data: exactCounts } = await admin.rpc("auction_round_counts", {
    _auction_id: auctionId,
    _round: round,
  });
  const counts = (Array.isArray(exactCounts) ? exactCounts[0] : exactCounts) as Row | null;
  const usedNumbers = counts
    ? Number(counts["taken_count"] || 0)
    : new Set(rows.map((r) => Number(r["amount"]))).size;

  // Public display names for bidders: first initial + last name only, so the
  // leaderboard/activity feed stay readable without exposing full identities.
  const bidderIds = [...new Set(rows.map((r) => String(r["user_id"])).filter(Boolean))];
  const names: Record<string, string> = {};
  if (bidderIds.length) {
    const { data: people } = await admin
      .from("profiles")
      .select("id, first_name, last_name, full_name, email")
      .in("id", bidderIds);
    for (const p of (people || []) as Row[]) {
      names[String(p["id"])] = publicDisplayName(p);
    }
  }

  // Full round log: every number is public, live included.
  const all = rows
    .slice()
    .sort((x, y) => new Date(String(y["created_date"])).getTime() - new Date(String(x["created_date"])).getTime())
    .map((r) => ({
      user_id: r["user_id"],
      amount: Number(r["amount"]),
      burned: !!r["burned"],
      created_date: r["created_date"],
      masked: false,
    }));

  return ok({
    burned,
    mine,
    names,
    all,
    revealed: ended,
    rate: (rate || {}) as Row,
    participation: (participation || null) as Row | null,
    round,
    ended,
    credits: Number((creditRow as Row | null)?.["credits"] || 0),
    extra_bid_price: Number(a["extra_bid_price"] || 0),
    // Closest to Price limits, mirrored from place_closest_bid.
    free_quota: Math.max(Number(a["bids_per_participant"] || 0), 1),
    extra_max: Number(a["extra_bid_price"] || 0) > 0 ? Math.max(Number(a["max_extra_numbers"] || 0), 0) : 0,
    max_number: Math.max(Math.round(Number(a["target_price"] || 0) * 100) - 1, 0) / 100,
    total_numbers: totalNumbers,
    free_numbers: Math.max(totalNumbers - usedNumbers, 0),
    ...(ended ? { winner_id: a["winner_id"] || null, winning_amount: Number(a["current_price"] || 0) } : {}),
  });


}

/**
 * Nearest still-free number to the one the caller just tried. Only the single
 * suggestion is returned, so the full set of taken numbers stays private.
 */
async function auctionFreeNumber(_user: Row, body: Payload) {
  const auctionId = body["auction_id"];
  if (!auctionId) return fail("Missing auction_id");
  const a = await getRow("auctions", auctionId);
  if (!a) return fail("not_found", 404);
  const round = Number(a["round"] || 1);
  const target = Number(a["target_price"] || 0);
  // The price itself is not a valid number: suggestions stop one cent below.
  const maxCents = Math.round(target * 100) - 1;
  if (maxCents < 1) return ok({ suggestion: null });

  const { data } = await admin
    .from("bids")
    .select("amount")
    .eq("auction_id", auctionId)
    .eq("round", round)
    .eq("archived", false)
    .limit(50000);
  const taken = new Set(((data || []) as Row[]).map((r) => Math.round(Number(r["amount"]) * 100)));

  const wanted = Math.min(Math.max(Math.round(Number(body["near"] || 0) * 100), 1), maxCents);
  for (let step = 0; step <= maxCents; step++) {
    for (const c of [wanted - step, wanted + step]) {
      if (c >= 1 && c <= maxCents && !taken.has(c)) return ok({ suggestion: c / 100 });
    }
  }
  return ok({ suggestion: null });
}

/**
 * Single source of truth for the number pool of one auction: total, taken,

 * burned and free numbers plus the live deadline, the configured warning
 * threshold and the fairness-guarded earliest possible end. Every UI surface
 * (participant panel, admin cards, live monitor) reads these same numbers.
 */
async function auctionNumberPool(_user: Row, body: Payload) {
  const auctionId = body["auction_id"];
  if (!auctionId) return fail("Missing auction_id");
  const a = await getRow("auctions", auctionId);
  if (!a) return fail("not_found", 404);

  const round = Number(a["round"] || 1);
  const { data } = await admin
    .from("bids")
    .select("amount, burned, created_date")
    .eq("auction_id", auctionId)
    .eq("round", round)
    .eq("archived", false)
    .order("created_date", { ascending: true })
    .limit(5000);
  const rows = (data || []) as Row[];

  const sealed = a["mode"] === "closest";
  const total = sealed ? Math.max(Math.round(Number(a["target_price"] || 0) * 100) - 1, 0) : 0;
  const takenSet = new Set<number>();
  const burnedSet = new Set<number>();
  // Free-number history: one point per bid, so charts can plot the drain.
  const history: { t: string; free: number; burned: number }[] = [];
  for (const r of rows) {
    const amount = Number(r["amount"]);
    takenSet.add(amount);
    if (r["burned"]) burnedSet.add(amount);
    history.push({
      t: String(r["created_date"]),
      free: Math.max(total - takenSet.size, 0),
      burned: burnedSet.size,
    });
  }

  const used = Math.min(takenSet.size, total || takenSet.size);
  const free = Math.max(total - used, 0);
  const freePct = total > 0 ? Math.round((free / total) * 100) : 0;
  const warnPct = Math.max(0, Math.min(100, Number(a["pool_warn_pct"] ?? 20)));
  const minRoundMinutes = Math.max(0, Number(a["min_round_minutes"] ?? 0));
  const startTime = a["start_time"] ? new Date(String(a["start_time"])).getTime() : null;
  const endTime = a["end_time"] ? new Date(String(a["end_time"])).getTime() : null;
  const guardEnd =
    startTime && minRoundMinutes > 0
      ? Math.min(startTime + minRoundMinutes * 60_000, endTime ?? Infinity)
      : null;
  // Closest to Price rounds run to their end time: the pool no longer shortens
  // the clock, so the projected end is the deadline itself.
  const projectedEnd = endTime;

  return ok({
    auction_id: String(auctionId),
    round,
    mode: a["mode"],
    sealed,
    total_numbers: total,
    used_numbers: used,
    burned_numbers: burnedSet.size,
    free_numbers: free,
    free_pct: freePct,
    burned: [...burnedSet].sort((x, y) => x - y),
    warn_pct: warnPct,
    warning: total > 0 && freePct <= warnPct,
    floor_numbers: total > 0 ? Math.max(Math.ceil(total * 0.05), 3) : 0,
    min_round_minutes: minRoundMinutes,
    status: a["status"],
    end_time: endTime ? new Date(endTime).toISOString() : null,
    earliest_end_time: guardEnd ? new Date(guardEnd).toISOString() : null,
    projected_end_time: projectedEnd ? new Date(projectedEnd).toISOString() : null,
    history,
    bids: rows.length,
    server_time: new Date().toISOString(),
  });
}


/**
 * Buys extra numbers (beyond the free quota) for a closest-price auction.
 * The wallet charge and the credit increment happen atomically in Postgres.
 */
async function buyBidCredits(user: Row, body: Payload) {
  if (isStaff(user)) return fail("staff_cannot_participate", 403);
  if (user["paused"]) return fail("account_suspended", 403);
  const auctionId = body["auction_id"];
  const count = Math.floor(Number(body["count"]));
  if (!auctionId || !count || count < 1) return fail("invalid_count");

  const a = await ensureAuctionState(await getRow("auctions", auctionId));
  if (!a) return fail("not_found", 404);

  const { data, error } = await admin.rpc("buy_bid_credits", {
    _auction_id: auctionId,
    _user_id: user["id"],
    _count: count,
  });
  if (error) return fail(error.message || "buy_credits_failed");
  const res = (data || {}) as Row;
  if (!res["ok"]) {
    if (res["error"] === "insufficient_funds_for_credits") {
      return fail(`insufficient_funds_for_credits:${res["balance"] || 0}:${res["total"] || 0}`);
    }
    return fail(String(res["error"] || "buy_credits_failed"));
  }
  return ok({ ok: true, credits: Number(res["credits"] || 0), charged: Number(res["charged"] || 0) });
}


/* ---------- Proof-of-payment images (TOPUP-PROOF-PLAN.md) ----------
 * Private bucket, no storage policies: only this service-role code touches it.
 * Members upload {user_id}/{uuid}.{ext} through a signed upload URL issued here;
 * staff upload staff/{transaction_id}/{uuid}.{ext} the same way when approving.
 * Nothing is trusted from the client: the file is re-read here, its magic bytes
 * checked and its SHA-256 stored before it is attached to a request. */
const PROOF_BUCKET = "topup-proofs";
const PROOF_MAX_BYTES = 2 * 1024 * 1024;
const PROOF_EXT: Record<string, string> = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png" };
const PROOF_VIEW_SECONDS = 300;
const PROOF_UPLOADS_PER_HOUR = 10;
const MAX_PENDING_TOPUPS = 3;
const UUID_RE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

const memberProofRe = (userId: string) => new RegExp(`^${userId}/${UUID_RE}\\.(webp|jpg|png)$`);
const staffProofRe = (txnId: string) => new RegExp(`^staff/${txnId}/${UUID_RE}\\.(webp|jpg|png)$`);

/** JPEG, PNG or WebP by content, whatever the name or declared type says. */
function isProofImage(b: Uint8Array) {
  const jpeg = b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  const png = b.length > 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v);
  const ascii = (from: number, to: number) => String.fromCharCode(...b.slice(from, to));
  const webp = b.length > 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
  return jpeg || png || webp;
}

/** A signed upload URL for a path this server picks; the caller can't choose where it lands. */
async function proofUploadUrl(folder: string, contentType: unknown) {
  const ext = PROOF_EXT[String(contentType || "")];
  if (!ext) return fail("proof_invalid");
  // Rate limit: uploads in this folder during the last hour.
  const { data: recent } = await admin.storage.from(PROOF_BUCKET).list(folder, {
    limit: PROOF_UPLOADS_PER_HOUR,
    sortBy: { column: "created_at", order: "desc" },
  });
  const hourAgo = Date.now() - 3600_000;
  const lastHour = (recent || []).filter((o: Row) => new Date(o.created_at).getTime() > hourAgo).length;
  if (lastHour >= PROOF_UPLOADS_PER_HOUR) return fail("proof_rate_limited", 429);

  const path = `${folder}/${crypto.randomUUID()}.${ext}`;
  const { data, error } = await admin.storage.from(PROOF_BUCKET).createSignedUploadUrl(path);
  if (error || !data?.token) return fail("proof_upload_unavailable", 500);
  return ok({ path, token: data.token });
}

/** Re-read an uploaded proof: exists, ≤ 2 MB, really an image. Returns its SHA-256. */
async function verifyProof(path: string): Promise<{ sha256: string } | { error: string }> {
  const { data, error } = await admin.storage.from(PROOF_BUCKET).download(path);
  if (error || !data) return { error: "proof_missing" };
  const bytes = new Uint8Array(await data.arrayBuffer());
  if (!bytes.length) return { error: "proof_missing" };
  if (bytes.length > PROOF_MAX_BYTES) return { error: "proof_too_large" };
  if (!isProofImage(bytes)) {
    await admin.storage.from(PROOF_BUCKET).remove([path]);
    return { error: "proof_invalid" };
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return { sha256: Array.from(digest, (x) => x.toString(16).padStart(2, "0")).join("") };
}

/** Member: where to upload a payment screenshot before submitting a manual top-up. */
async function topupProofUploadUrl(user: Row, body: Payload) {
  if (isStaff(user)) return fail("staff_cannot_participate", 403);
  if (user["paused"]) return fail("account_suspended", 403);
  if (isDenied(user, "topup_wallet")) return fail("permission_denied", 403);
  return proofUploadUrl(String(user["id"]), body["content_type"]);
}

/** Staff: where to upload the screenshot of the payment received, before approving. */
async function topupReceiptUploadUrl(_actor: Row, body: Payload) {
  const txnId = String(body["transaction_id"] || "");
  if (!new RegExp(`^${UUID_RE}$`).test(txnId)) return fail("Missing transaction_id");
  const txn = await getRow("wallet_transactions", txnId);
  if (!txn || txn["type"] !== "topup") return fail("not_found", 404);
  if (txn["status"] !== "pending") return fail("Transaction not pending", 409);
  return proofUploadUrl(`staff/${txnId}`, body["content_type"]);
}

/**
 * Staff: short-lived links to a top-up's images, plus warnings when the same
 * screenshot or reference was used on another top-up. Each view is logged.
 */
async function topupProofUrl(actor: Row, body: Payload) {
  const txnId = String(body["transaction_id"] || "");
  if (!txnId) return fail("Missing transaction_id");
  const txn = await getRow("wallet_transactions", txnId);
  if (!txn || txn["type"] !== "topup") return fail("not_found", 404);

  const purged = !!txn["proofs_purged_at"];
  const sign = async (path: string | null) => {
    if (!path || purged) return null;
    const { data } = await admin.storage.from(PROOF_BUCKET).createSignedUrl(path, PROOF_VIEW_SECONDS);
    if (!data?.signedUrl) return null;
    // Signed against the internal SUPABASE_URL (http://kong:8000), which browsers can't reach.
    const u = new URL(data.signedUrl);
    return SITE_URL ? `${SITE_URL}${u.pathname}${u.search}` : data.signedUrl;
  };
  const [proofUrl, receivedUrl] = await Promise.all([sign(txn["proof_path"]), sign(txn["received_proof_path"])]);

  const { data: dups } = await admin.rpc("topup_duplicates", { _txn_id: txnId });
  const sameOf = (kind: string) =>
    (dups || []).filter((d: Row) => d["kind"] === kind).map((d: Row) => ({
      id: d["id"], user_id: d["user_id"], reference_code: d["reference_code"], status: d["status"], created_date: d["created_date"],
    }));

  if (proofUrl || receivedUrl) {
    await logAdminAction(actor, "topup_proof_viewed", "wallet_transaction", txnId, "");
  }
  return ok({
    proof_url: proofUrl,
    received_url: receivedUrl,
    expires_in: PROOF_VIEW_SECONDS,
    purged,
    duplicate_image: sameOf("image"),
    duplicate_reference: sameOf("reference"),
  });
}

let lastProofCleanup = 0;

/** Hourly (from the auction tick): drop never-attached uploads and proofs past 180 days. */
async function cleanupTopupProofs() {
  const { data, error } = await admin.rpc("topup_proof_cleanup_candidates", { _limit: 200 });
  if (error || !data?.length) return;
  const paths = new Set<string>();
  const txnIds: string[] = [];
  for (const r of data as Row[]) {
    if (r.path) paths.add(r.path);
    if (r.received_path) paths.add(r.received_path);
    if (r.transaction_id) txnIds.push(r.transaction_id);
  }
  if (paths.size) {
    const { error: rmErr } = await admin.storage.from(PROOF_BUCKET).remove([...paths]);
    if (rmErr) return;
  }
  // Paths and hashes stay on the row for the audit trail; only the files go.
  if (txnIds.length) {
    await admin.from("wallet_transactions").update({ proofs_purged_at: new Date().toISOString() }).in("id", txnIds);
  }
}

async function topup(user: Row, body: Payload) {
  if (isStaff(user)) return fail("staff_cannot_participate", 403);
  if (user["paused"]) return fail("account_suspended", 403);
  if (isDenied(user, "topup_wallet")) return fail("permission_denied", 403);

  const action = body["action"] || "init";

  if (action === "confirm") {
    const sessionId = body["session_id"];
    const methodId = body["method_id"];
    if (!sessionId || !methodId) return fail("Missing session data");

    const { data: existing } = await admin
      .from("wallet_transactions")
      .select("*")
      .eq("provider_txn_id", sessionId)
      .limit(1);
    if (existing?.length) {
      const prior = existing[0] as Row;
      if (prior["user_id"] !== user["id"]) return fail("Forbidden", 403);
      return ok({ status: "confirmed", already: true, amount: prior["amount"] });
    }

    const cred = await credentialFor(methodId);
    if (!cred?.secret_key) return fail("Payment method not configured");

    const sres = await fetch(`https://api.stripe.com/v1/checkout/sessions/${sessionId}`, {
      headers: { Authorization: `Bearer ${cred.secret_key}` },
    });
    const sess: Row = await sres.json();
    if (!sess || sess["error"]) return fail(sess?.["error"]?.message || "Stripe lookup failed");
    if (sess["payment_status"] !== "paid") return fail("unpaid");

    // The session must belong to the caller and to the method that created it.
    const meta = (sess["metadata"] || {}) as Row;
    if (String(meta["user_id"] || "") !== String(user["id"])) return fail("Forbidden", 403);
    if (meta["payment_method_id"] && String(meta["payment_method_id"]) !== String(methodId)) {
      return fail("Forbidden", 403);
    }

    const creditAmount = Number(meta["amount"] || 0);
    if (creditAmount <= 0) return fail("Invalid amount");

    // The unique index on provider_txn_id makes a concurrent second confirm fail
    // here instead of crediting the wallet twice.
    const { error: insErr } = await admin.from("wallet_transactions").insert({
      user_id: user["id"],
      type: "topup",
      amount: creditAmount,
      description: "Card top-up",
      status: "confirmed",
      payment_method_id: methodId,
      provider: "stripe",
      provider_txn_id: sessionId,
      reference: String(sess["id"] || ""),
    });
    if (insErr) {
      if (String(insErr.code) === "23505") return ok({ status: "confirmed", already: true, amount: creditAmount });
      return fail(insErr.message || "topup_failed");
    }
    return ok({ status: "confirmed", amount: creditAmount });
  }

  const methodId = body["payment_method_id"];
  if (!methodId) return fail("method_required");
  const method = await getRow("payment_methods", methodId);
  if (!method || !method["enabled"]) return fail("method_unavailable");

  // A card gateway with no currency charges USD directly: no conversion.
  if (method["type"] === "live_gateway" && method["provider"] === "stripe" && !method["currency"]) {
    const amount = Number(body["amount"]);
    if (!Number.isFinite(amount) || amount <= 0 || !twoDecimals(amount)) return fail("invalid_amount");
    const cred = await credentialFor(methodId);
    if (!cred?.secret_key) return fail("Payment method not configured");

    // Currency is fixed on the server (USD), never chosen by the caller.
    const currency = CURRENCY;
    const unit = CURRENCY_UNIT;
    const origin = body["app_url"] || String(body["success_url"] || "").replace(/\/wallet.*$/, "") || "";

    const form = new URLSearchParams();
    form.set("mode", "payment");
    form.set("payment_method_types[0]", "card");
    form.set("line_items[0][name]", "Wallet top-up");
    form.set("line_items[0][amount]", String(Math.round(amount * unit)));
    form.set("line_items[0][currency]", currency.toLowerCase());
    form.set("line_items[0][quantity]", "1");
    form.set("success_url", `${origin}/wallet?session_id={CHECKOUT_SESSION_ID}&method_id=${methodId}`);
    form.set("cancel_url", `${origin}/wallet`);
    form.set("metadata[user_id]", user["id"]);
    form.set("metadata[payment_method_id]", methodId);
    form.set("metadata[amount]", String(amount));

    const sres = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cred.secret_key}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    });
    const sess: Row = await sres.json();
    if (!sess["id"]) return fail(sess["error"]?.message || "Stripe error");
    return ok({ status: "redirect", url: sess["url"] });
  }

  // Manual methods (GCash, bank transfer…): the member enters what they pay,
  // in the method's currency. The server - never the caller - decides the
  // currency, rate, fee and USD credit, and saves them on the request.
  const paidCurrency = String(method["currency"] || "PHP");
  if (body["currency"] && String(body["currency"]) !== paidCurrency) return fail("currency_mismatch");
  // Older clients sent the paid figure as "php_amount" / "amount".
  const paid = Number(body["paid_amount"] ?? body["php_amount"] ?? body["amount"]);
  if (!Number.isFinite(paid) || paid <= 0 || !twoDecimals(paid)) return fail("invalid_amount");

  const cfg = await topupRate(paidCurrency);
  if (!cfg || !cfg.enabled || !cfg.rate) return fail("topup_rate_not_set");
  if (paid < cfg.min) return fail(`amount_below_min:${cfg.min}:${paidCurrency}`);
  if (paid > cfg.max) return fail(`amount_above_max:${cfg.max}:${paidCurrency}`);
  // The member saw a preview at some rate; if staff changed it since, show the
  // new figures instead of crediting something they did not agree to.
  const expected = body["expected_rate"];
  if (expected !== undefined && expected !== null &&
      Math.round(Number(expected) * RATE_UNITS) !== Math.round(cfg.rate * RATE_UNITS)) {
    return { data: { error: "topup_rate_changed", rate: cfg.rate, fee: cfg.fee }, status: 409 };
  }
  const quote = quoteTopup(paid, cfg.rate, cfg.fee);
  if (quote.usdCents <= 0) return fail("amount_below_fee");

  // One request per form submission: the client sends a fresh request_id per
  // attempt, and the unique provider_txn_id turns a double click / retry into
  // a no-op instead of a second request.
  const requestId = String(body["request_id"] || "").trim();
  const providerTxnId = /^[A-Za-z0-9-]{8,64}$/.test(requestId) ? `topup:${user["id"]}:${requestId}` : null;
  const cols = "id, amount, paid_amount, paid_currency, fx_rate, fee_amount, reference_code, status";

  // A retry of a request that already went through: same answer, no new checks.
  if (providerTxnId) {
    const { data: prior } = await admin.from("wallet_transactions").select(cols)
      .eq("provider_txn_id", providerTxnId).maybeSingle();
    if (prior) return ok({ ...prior, status: "pending", already: true });
  }

  // Proof of payment is required for every manual top-up.
  const proofPath = String(body["proof_path"] || "");
  if (!proofPath) return fail("proof_required");
  if (!memberProofRe(String(user["id"])).test(proofPath)) return fail("proof_invalid");

  const { count: pendingCount } = await admin.from("wallet_transactions")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user["id"]).eq("type", "topup").eq("status", "pending");
  if ((pendingCount || 0) >= MAX_PENDING_TOPUPS) return fail(`too_many_pending:${MAX_PENDING_TOPUPS}`);

  const proof = await verifyProof(proofPath);
  if ("error" in proof) return fail(proof.error);

  const { data: created, error: insErr } = await admin
    .from("wallet_transactions")
    .insert({
      user_id: user["id"],
      type: "topup",
      amount: quote.usd,
      currency: CURRENCY,
      paid_amount: quote.paid,
      paid_currency: paidCurrency,
      fx_rate: quote.rate,
      fee_amount: quote.fee,
      description: method["name"],
      status: "pending",
      payment_method_id: methodId,
      reference: String(body["reference"] || "").trim().slice(0, 120),
      provider: method["provider"] || method["type"],
      provider_txn_id: providerTxnId,
      proof_path: proofPath,
      proof_sha256: proof.sha256,
      proof_uploaded_at: new Date().toISOString(),
    })
    .select(cols)
    .single();
  if (insErr) {
    if (String(insErr.code) === "23505") {
      // A concurrent double submit of the same request…
      if (providerTxnId) {
        const { data: prior } = await admin
          .from("wallet_transactions")
          .select(cols)
          .eq("provider_txn_id", providerTxnId)
          .maybeSingle();
        if (prior) return ok({ ...prior, status: "pending", already: true });
      }
      // …otherwise this upload is already attached to another request.
      return fail("proof_already_used");
    }
    return fail(insErr.message || "topup_failed", 500);
  }
  await alertNewTopup(String(created?.["id"] || ""));
  return ok({ ...(created || {}), status: "pending" });
}

/**
 * Admin: add or update one top-up currency - its rate (units per $1), flat
 * fee, limits and whether members can use it. The log_topup_rate_change
 * trigger writes topup_rate_history.
 */
async function setTopupRate(actor: Row, body: Payload) {
  const currency = String(body["currency"] || "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency) || currency === CURRENCY) return fail("invalid_currency");
  const name = String(body["name"] || "").trim().slice(0, 60);
  const symbol = body["symbol"] === undefined ? undefined : String(body["symbol"] || "").trim();
  if (symbol !== undefined && symbol.length > 5) return fail("invalid_symbol");
  const enabled = body["enabled"] !== false;
  const rawRate = body["rate"];
  const rate = rawRate === null || rawRate === undefined || rawRate === "" ? null : Number(rawRate);
  const fee = Number(body["fee"] ?? 0);
  const min = Number(body["min"]);
  const max = Number(body["max"]);
  const sixDecimals = (n: number) => Math.abs(Math.round(n * RATE_UNITS) - n * RATE_UNITS) < 1e-4;
  if (rate !== null && (!Number.isFinite(rate) || rate <= 0 || rate > 1_000_000 || !sixDecimals(rate))) {
    return fail("invalid_rate");
  }
  if (enabled && rate === null) return fail("rate_required");
  if (!Number.isFinite(fee) || fee < 0 || !twoDecimals(fee)) return fail("invalid_fee");
  if (!Number.isFinite(min) || min <= 0 || !twoDecimals(min)) return fail("invalid_min");
  if (!Number.isFinite(max) || max < min || !twoDecimals(max)) return fail("invalid_max");
  if (fee >= min) return fail("fee_not_below_min");

  const before = await topupRate(currency);
  const values: Row = {
    currency, rate_per_usd: rate, fee, min_amount: min, max_amount: max, enabled, updated_by: actor["id"],
  };
  if (name) values["name"] = name;
  if (symbol !== undefined) values["symbol"] = symbol;
  if (body["sort_order"] !== undefined) values["sort_order"] = Number(body["sort_order"]) || 0;

  const { data, error } = await admin
    .from("topup_rates")
    .upsert(values, { onConflict: "currency" })
    .select("*")
    .single();
  if (error) return fail(error.message || "write_failed", 500);

  await logAdminAction(actor, "topup_rate_changed", "topup_rate", currency,
    JSON.stringify({ from: before, to: { rate, fee, min, max, enabled } }));
  return ok({ ok: true, rate: data });
}

async function credentialFor(methodId: string) {
  const { data } = await admin
    .from("payment_method_credentials")
    .select("*")
    .eq("payment_method_id", methodId)
    .limit(1);
  return (data?.[0] as Row) || null;
}

/** What the admin screen may know about a saved key: that it exists, and its last 4 characters. */
const keyHint = (value: unknown) => {
  const key = String(value || "");
  return { set: !!key, last4: key.length >= 12 ? key.slice(-4) : "" };
};

/** Admin: is a gateway's key saved? Never returns the key itself. */
async function paymentCredentialStatus(_actor: Row, body: Payload) {
  const methodId = body["payment_method_id"];
  if (!methodId) return fail("method_required");
  const cred = await credentialFor(methodId);
  return ok({ secret: keyHint(cred?.["secret_key"]), publishable: keyHint(cred?.["publishable_key"]) });
}

/**
 * Super admin: save a gateway's keys. A blank field keeps the saved key. The
 * keys are write-only: no action sends them back.
 */
async function setPaymentCredential(actor: Row, body: Payload) {
  if (!actor["is_super"]) return fail("Only a super admin can change payment keys", 403);
  const methodId = body["payment_method_id"];
  if (!methodId) return fail("method_required");
  const method = await getRow("payment_methods", methodId);
  if (!method) return fail("not_found", 404);
  if (method["type"] !== "live_gateway") return fail("Only live gateways use keys");

  const secret = String(body["secret_key"] || "").trim();
  const publishable = String(body["publishable_key"] || "").trim();
  for (const key of [secret, publishable]) {
    // Printable ASCII, no spaces: anything else is a bad paste.
    if (key && !/^[!-~]{8,500}$/.test(key)) return fail("That key doesn't look right. Copy it again.");
  }
  if (/^pk_/.test(secret)) return fail("That is a publishable key. Enter the secret key.");
  // The publishable field isn't treated as a secret, so never store one there.
  if (/^(sk|rk|whsec)_/.test(publishable)) return fail("That is a secret key. Enter the publishable key.");

  const values: Row = {};
  if (secret) values["secret_key"] = secret;
  if (publishable) values["publishable_key"] = publishable;
  if (!Object.keys(values).length) return paymentCredentialStatus(actor, body);

  const { data: updated } = await mustWrite(
    admin.from("payment_method_credentials").update(values).eq("payment_method_id", methodId).select("id"),
  );
  if (!updated?.length) {
    await mustWrite(
      admin.from("payment_method_credentials").insert({ ...values, payment_method_id: methodId, created_by: actor["id"] }),
    );
  }

  // Which keys changed, never their values.
  await logAdminAction(actor, "payment_keys_changed", "payment_method", String(methodId),
    JSON.stringify({ method: method["name"], changed: Object.keys(values) }));
  return paymentCredentialStatus(actor, body);
}

async function requestRefund(user: Row, body: Payload) {
  const txnId = body["original_transaction_id"];
  if (!txnId) return fail("Missing transaction");

  const txn = await getRow("wallet_transactions", txnId);
  if (!txn || txn["user_id"] !== user["id"]) return fail("not_found");
  if (txn["status"] !== "confirmed") return fail("not_confirmed");

  // Refused while the auction is live, or when that charge was already paid
  // back (for example by the automatic no-winner refund).
  const { data: check, error: checkErr } = await admin.rpc("refund_wallet_charge", {
    _txn_id: txnId,
    _dry_run: true,
  });
  if (checkErr) return fail(checkErr.message || "refund_check_failed", 500);
  if (!(check as Row)?.["ok"]) return fail(String((check as Row)?.["error"] || "not_refundable"));

  const { data: existing } = await admin
    .from("refund_requests")
    .select("id")
    .eq("original_transaction_id", txnId)
    .eq("status", "pending")
    .limit(1);
  if (existing?.length) return fail("already_requested");

  await admin.from("refund_requests").insert({
    user_id: user["id"],
    original_transaction_id: txnId,
    reason: body["reason"] || "",
    status: "pending",
  });
  return ok();
}

async function claimFulfilment(user: Row, body: Payload) {
  const auctionId = body["auction_id"];
  if (!auctionId) return fail("Missing auction_id");

  const a = await getRow("auctions", auctionId);
  if (!a) return fail("not_found", 404);
  if (!["ended", "archived", "live"].includes(a["status"])) return fail("auction_not_ended");
  if (a["winner_id"] !== user["id"]) return fail("not_winner");

  // One fulfilment per round: the same user may win this auction again after
  // a relaunch. Rows from before rounds were recorded have round = null.
  const round = Number(a["round"] || 1);
  const { data: existing } = await admin
    .from("fulfilments")
    .select("*")
    .eq("auction_id", auctionId)
    .eq("winner_id", user["id"])
    .or(`round.eq.${round},round.is.null`)
    .limit(1);
  if (existing?.length) return ok({ ok: true, fulfilment: existing[0], already: true });

  const method = body["method"] === "pickup" ? "pickup" : "shipping";
  const values: Row = { auction_id: auctionId, winner_id: user["id"], method, status: "pending", round };

  if (method === "shipping") {
    const addr = body["address"] || {};
    if (!addr.line1 || !addr.city || !addr.name) return fail("incomplete_address");
    Object.assign(values, {
      address_name: addr.name,
      address_phone: addr.phone || "",
      address_line1: addr.line1,
      address_line2: addr.line2 || "",
      address_city: addr.city,
      address_state: addr.state || "",
      address_country: addr.country || "",
      address_zip: addr.zip || "",
    });
  } else {
    values["pickup_notes"] = body["pickup_notes"] || "";
  }

  const { data: created, error } = await admin.from("fulfilments").insert(values).select().single();
  if (error) return fail(error.message, 500);
  return ok({ ok: true, fulfilment: created });
}

/* -------------------------------- admin -------------------------------- */

/**
 * One page of accounts for the admin Staff / Participants tables. Search, filters,
 * sort, the page slice and the total count all run in Postgres, so the screens
 * stay correct however many accounts exist.
 *   payload: { type, page, pageSize, search, status, idsOnly, counts }
 *   type: "participant" (default) | "staff" (super admins only)
 *   status: "all" | one status | a list of statuses
 *   -> { users, notes, total, page, pageSize, pageCount }
 *   idsOnly -> { ids, total }     counts -> { counts: { pending, verified, rejected } }
 */
async function listUsers(actor: Row, body: Payload = {}) {
  const page = Math.max(1, Number(body["page"]) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(body["pageSize"]) || 25));
  // PostgREST `or` syntax: commas, parens and wildcards in the term would break the filter.
  const search = String(body["search"] || "").replace(/[%,()*\\]/g, " ").trim();
  const statuses: string[] = Array.isArray(body["status"])
    ? (body["status"] as unknown[]).map(String)
    : body["status"] && body["status"] !== "all" ? [String(body["status"])] : [];
  const status = statuses.length ? statuses.join(",") : "all";
  const type = body["type"] === "staff" ? "staff" : "participant";
  if (type === "staff" && !actor["is_super"]) return fail("Only a super admin can manage staff", 403);
  const idsOnly = body["idsOnly"] === true;
  const countsOnly = body["counts"] === true;
  const countriesOnly = body["countries"] === true;
  // Exact country filter (the Participants country dropdown); "all" / empty = any.
  const country = body["country"] && body["country"] !== "all" ? String(body["country"]) : "";
  // Registration date range (ISO timestamps from the admin date bar); invalid = ignored.
  const isoOrEmpty = (v: unknown) => (v && !Number.isNaN(Date.parse(String(v))) ? new Date(String(v)).toISOString() : "");
  const fromDate = isoOrEmpty(body["from"]);
  const toDate = isoOrEmpty(body["to"]);
  // Column sort from the admin table: "email" (A-Z) or "-email" (Z-A). Only
  // these profile columns are accepted; anything else keeps newest first.
  const SORTABLE = ["full_name", "email", "phone", "country", "created_date", "verification_status"];
  const rawSort = String(body["sort"] || "");
  const sortCol = rawSort.replace(/^-/, "");
  const sortBy = SORTABLE.includes(sortCol) ? sortCol : "created_date";
  const sortAsc = SORTABLE.includes(sortCol) ? !rawSort.startsWith("-") : false;

  // Signups older than the handle_new_user trigger get their profile row here
  // (one INSERT ... WHERE NOT EXISTS), on the unfiltered first page only.
  if (page === 1 && !search && status === "all" && type === "participant" && !idsOnly && !countsOnly) {
    await admin.rpc("backfill_missing_profiles").then(() => undefined, () => undefined);
  }

  const build = (fields: string, opts: { head?: boolean; statuses?: string[] } = {}) => {
    let q = admin.from("profiles").select(fields, { count: "exact", head: !!opts.head });
    const only = opts.statuses ?? statuses;
    q = q.eq("account_type", type);
    if (search) {
      q = q.or(["full_name", "email", "phone", "country"].map((c) => `${c}.ilike.%${search}%`).join(","));
    }
    if (country) q = q.eq("country", country);
    if (fromDate) q = q.gte("created_date", fromDate);
    if (toDate) q = q.lte("created_date", toDate);
    if (only.length === 1) q = q.eq("verification_status", only[0]);
    else if (only.length > 1) q = q.in("verification_status", only);
    q = q.order(sortBy, { ascending: sortAsc, nullsFirst: false });
    // Stable paging when many rows share a value (same country, status...).
    return sortBy === "created_date" ? q : q.order("created_date", { ascending: false });
  };

  if (countriesOnly) {
    // Country dropdown: every distinct country on file for this account type.
    const seen = new Set<string>();
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin.from("profiles").select("country")
        .eq("account_type", type).not("country", "is", null).order("country").range(from, from + 999);
      if (error) return fail(error.message, 500);
      (data || []).forEach((r: Row) => { const c = String(r["country"] || "").trim(); if (c) seen.add(c); });
      if (!data || data.length < 1000) break;
    }
    return ok({ countries: [...seen].sort((a, b) => a.localeCompare(b)) });
  }

  if (countsOnly) {
    // Verification stat cards: one head-only count per status.
    const keys = ["pending", "verified", "rejected"];
    const results = await Promise.all(keys.map((k) => build("id", { head: true, statuses: [k] })));
    const counts: Record<string, number> = {};
    keys.forEach((k, i) => { counts[k] = Number(results[i].count || 0); });
    return ok({ counts });
  }

  if (idsOnly) {
    // "Select all matching" in Participants: ids only, in batches past the row cap.
    const ids: string[] = [];
    let total = 0;
    for (let from = 0; ; from += 1000) {
      const { data, count, error } = await build("id").range(from, from + 999);
      if (error) return fail(error.message, 500);
      total = Number(count || 0);
      ids.push(...(data || []).map((r: Row) => String(r["id"])));
      if (!data?.length || ids.length >= total) break;
    }
    return ok({ ids, total });
  }

  const from = (page - 1) * pageSize;
  const { data: profiles, count, error } = await build("*").range(from, from + pageSize - 1);
  if (error) return fail(error.message, 500);
  const rows = (profiles || []) as Row[];
  const total = Number(count || 0);

  const pageIds = rows.map((p) => p["id"]);
  const { data: notes } = pageIds.length
    ? await admin.from("participant_notes").select("*").in("user_id", pageIds).order("created_date", { ascending: false })
    : { data: [] };

  const staff = type === "staff" ? await staffDetails(rows) : null;
  return ok({
    users: rows.map((u) => ({
      ...u,
      role: type === "staff" ? "admin" : "user",
      is_verified: u["verification_status"] === "verified",
      ...(staff?.get(String(u["id"])) || {}),
    })),
    notes: notes || [],
    total,
    page,
    pageSize,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
  });
}

/** Staff page extras: does the account still have access, and did it accept the invite? */
async function staffDetails(rows: Row[]) {
  const ids = rows.map((r) => String(r["id"]));
  const out = new Map<string, Row>();
  if (!ids.length) return out;
  const { data: access } = await admin.from("user_roles").select("user_id").eq("role", "admin").in("user_id", ids);
  const withAccess = new Set((access || []).map((r: Row) => String(r.user_id)));
  await Promise.all(ids.map(async (id) => {
    const { data } = await admin.auth.admin.getUserById(id);
    out.set(id, {
      has_access: withAccess.has(id),
      invite_pending: !!data?.user && !data.user.email_confirmed_at,
      last_sign_in_at: data?.user?.last_sign_in_at || null,
    });
  }));
  return out;
}

async function updateUser(actor: Row, body: Payload) {
  const userId = body["user_id"];
  if (!userId) return fail("Missing user_id");

  const target = await getUser(userId);
  if (!target) return fail("User not found", 404);
  if (isStaff(target) && !actor["is_super"]) return fail("Only a super admin can edit staff accounts", 403);

  const patch: Row = {};
  if (body["full_name"] !== undefined) patch["full_name"] = body["full_name"];
  // Verifying is its own permission; an unchanged status is not a change.
  const verifies = body["verification_status"] !== undefined &&
    (body["verification_status"] !== target["verification_status"] || (body["verification_note"] ?? "") !== (target["verification_note"] ?? ""));
  if (verifies) {
    if (!(await allowedTo(actor["id"], "users.verify"))) return fail("Your role cannot change verification", 403);
    if (["pending", "verified", "rejected"].includes(body["verification_status"])) {
      patch["verification_status"] = body["verification_status"];
    }
    if (body["verification_note"] !== undefined) patch["verification_note"] = body["verification_note"];
  }
  if (body["permissions"] && typeof body["permissions"] === "object") {
    const out = { ...(target["permissions"] || {}) };
    for (const cap of CAPS) {
      const v = body["permissions"][cap];
      if (v === "allow" || v === "deny" || v === "inherit") out[cap] = v;
    }
    patch["permissions"] = out;
  }

  if (!Object.keys(patch).length) return ok({ ok: true, unchanged: true });
  await mustWrite(admin.from("profiles").update(patch).eq("id", userId));
  return ok();
}

/* --------------------------------- staff -------------------------------- */

/** A role that can be given to staff. Super admin is never assigned from the site. */
async function assignableRole(slug: unknown): Promise<Row | null> {
  if (!slug || slug === "super_admin") return null;
  const { data } = await admin.from("roles").select("id, slug, name").eq("slug", String(slug)).maybeSingle();
  return data as Row | null;
}

/** Makes an account staff with this role (also used to restore removed access). */
async function grantStaffAccess(userId: string, role: Row, extra: Row = {}) {
  await mustWrite(admin.from("profiles").update({ account_type: "staff", staff_role: role["slug"], ...extra }).eq("id", userId));
  await mustWrite(admin.from("user_roles").upsert({ user_id: userId, role: "admin" }, { onConflict: "user_id,role" }));
}

async function staffTarget(actor: Row, body: Payload): Promise<{ target?: Row; error?: Result }> {
  if (!actor["is_super"]) return { error: fail("Only a super admin can manage staff", 403) };
  if (!body["user_id"]) return { error: fail("Missing user_id") };
  const target = await getUser(String(body["user_id"]));
  if (!target || !isStaff(target)) return { error: fail("Staff account not found", 404) };
  if (target["is_super"] || target["id"] === actor["id"]) return { error: fail("A super admin's access can't be changed here", 403) };
  return { target };
}

/** Change a staff member's role, or give access back after it was removed. */
async function setStaffRole(actor: Row, body: Payload) {
  const { target, error } = await staffTarget(actor, body);
  if (!target) return error!;
  const role = await assignableRole(body["role"]);
  if (!role) return fail("Choose a valid role");
  // Removed access also suspended the account; a separate suspension stays.
  const restoring = target["role"] !== "admin";
  await grantStaffAccess(target["id"], role, restoring ? { paused: false } : {});
  await logAdminAction(actor, restoring ? "staff_access_restored" : "staff_role_changed", "user", target["id"],
    `${target["email"]}: ${target["staff_role"] || "none"} -> ${role["slug"]}`);
  return ok();
}

/** Ends admin access. The account stays staff and suspended, never a customer. */
async function removeStaffAccess(actor: Row, body: Payload) {
  const { target, error } = await staffTarget(actor, body);
  if (!target) return error!;
  await mustWrite(admin.from("user_roles").delete().eq("user_id", target["id"]).eq("role", "admin"));
  await mustWrite(admin.from("profiles").update({ account_type: "staff", staff_role: null, paused: true }).eq("id", target["id"]));
  await logAdminAction(actor, "staff_access_removed", "user", target["id"], `${target["email"]}: ${target["staff_role"] || "none"}`);
  return ok();
}

async function pauseUser(actor: Row, body: Payload) {
  const userId = body["user_id"];
  if (!userId) return fail("Missing user_id");
  const pause = !!body["pause"];

  const target = await getUser(userId);
  if (!target) return fail("User not found", 404);
  if (target["is_super"]) return fail("Cannot suspend a super admin", 403);
  if (isStaff(target) && !actor["is_super"]) return fail("Only a super admin can suspend staff", 403);
  if (userId === actor["id"]) return fail("Cannot suspend yourself");

  await mustWrite(admin.from("profiles").update({ paused: pause }).eq("id", userId));

  const title = pause ? "Account suspended" : "Account reactivated";
  const text = pause
    ? "Your account has been suspended by an administrator. You can no longer log in or participate in auctions."
    : "Your account has been reactivated. You can log in and bid again.";
  await notify({ user_id: userId, title, body: text, type: pause ? "warning" : "success" });
  await emailUser(target["email"], title, text);
  return ok({ ok: true, paused: pause });
}

/**
 * Admin gift: adds free bid credits (extra numbers beyond the free quota) to
 * one or many participants for a specific auction. No wallet charge.
 */
async function grantBidCredits(actor: Row, body: Payload) {
  const auctionId = body["auction_id"];
  const ids = Array.isArray(body["user_ids"]) ? (body["user_ids"] as string[]) : [];
  const count = Math.floor(Number(body["count"] ?? 1));
  if (!auctionId) return fail("Missing auction_id");
  if (!ids.length) return fail("No participants selected");
  if (!count || count < 1 || count > 100) return fail("invalid_count");

  const a = await getRow("auctions", String(auctionId));
  if (!a) return fail("Auction not found", 404);
  const round = Number(a["round"] || 1);

  const { data: existing } = await admin
    .from("bid_credits")
    .select("user_id, credits")
    .eq("auction_id", auctionId)
    .eq("round", round)
    .in("user_id", ids);

  const current = new Map<string, number>();
  (existing || []).forEach((r: Row) => current.set(String(r["user_id"]), Number(r["credits"] || 0)));

  const rows = ids.map((uid) => ({
    auction_id: String(auctionId),
    user_id: uid,
    round,
    credits: (current.get(uid) || 0) + count,
    updated_date: new Date().toISOString(),
  }));

  const { error } = await admin
    .from("bid_credits")
    .upsert(rows, { onConflict: "auction_id,user_id,round" });
  if (error) return fail(error.message || "grant_failed");

  for (const uid of ids) {
    await notify({
      user_id: uid,
      title: "Free bids added",
      body: `You received ${count} free bid${count > 1 ? "s" : ""} for "${a["title"]}".`,
      type: "success",
      auction_id: String(auctionId),
    });
  }
  await logAdminAction(actor, "bid_credits_granted", "auction", String(auctionId), JSON.stringify({ count, users: ids.length }));
  return ok({ ok: true, granted: ids.length, count });
}



async function deleteUser(actor: Row, body: Payload) {
  const userId = body["user_id"];
  if (!userId) return fail("Missing user_id");
  if (userId === actor["id"]) return fail("Cannot delete yourself");

  const target = await getUser(userId);
  if (!target) return fail("User not found", 404);
  if (target["is_super"]) return fail("Cannot delete a super admin", 403);
  if (isStaff(target) && !actor["is_super"]) return fail("Only a super admin can delete staff", 403);

  await admin.auth.admin.deleteUser(userId).catch(() => null);
  await mustWrite(admin.from("profiles").delete().eq("id", userId));
  return ok();
}

async function resolveVerification(_actor: Row, body: Payload) {
  const userId = body["user_id"];
  if (!userId) return fail("Missing user_id");
  const decision = body["decision"] === "reject" ? "rejected" : "verified";

  await admin
    .from("profiles")
    .update({ verification_status: decision, verification_note: body["note"] || "" })
    .eq("id", userId);

  const text =
    decision === "verified"
      ? "Your account has been verified. You can now join and bid in auctions."
      : `Your account was not approved, so you can't join auctions or bid. ${body["note"] || ""}`.trim();
  const title = decision === "verified" ? "Account verified" : "Account not approved";

  await notify({ user_id: userId, title, body: text, type: decision === "verified" ? "success" : "warning" });
  const target = await getRow("profiles", userId);
  await emailUser(target?.["email"], title, text);
  return ok({ ok: true, status: decision });
}

async function approveTopup(actor: Row, body: Payload) {
  const txnId = body["transaction_id"];
  const decision = body["decision"] === "reject" ? "reject" : "approve";
  if (!txnId) return fail("Missing transaction_id");

  const txn = await getRow("wallet_transactions", txnId);
  if (!txn) return fail("not_found", 404);
  if (txn["status"] !== "pending") return fail("Transaction not pending");

  const approved = decision === "approve";
  const reason = String(body["reason"] || "").trim().slice(0, 300);

  // Approving needs both images: the member's payment screenshot and staff's
  // screenshot of the payment as received. Rejecting needs neither.
  const receipt: Row = {};
  if (approved) {
    if (!txn["proof_path"]) return fail("proof_missing_member", 409);
    const receivedPath = String(body["received_proof_path"] || "");
    if (!receivedPath) return fail("received_proof_required");
    if (!staffProofRe(String(txnId)).test(receivedPath)) return fail("proof_invalid");
    const checked = await verifyProof(receivedPath);
    if ("error" in checked) return fail(checked.error);
    Object.assign(receipt, {
      received_proof_path: receivedPath,
      received_proof_sha256: checked.sha256,
      received_proof_by: actor["id"],
      received_proof_at: new Date().toISOString(),
    });
  }

  // Conditional on "pending": two admins clicking at once cannot credit twice.
  const { data: updated, error: updErr } = await admin
    .from("wallet_transactions")
    .update({
      status: approved ? "confirmed" : "failed",
      notes: `${approved ? "Approved" : "Rejected"} by ${actor["email"] || actor["id"]}${reason ? `: ${reason}` : ""}`,
      ...receipt,
    })
    .eq("id", txnId)
    .eq("status", "pending")
    .select("id");
  if (updErr) return fail(updErr.message || "write_failed", 500);
  if (!updated?.length) return fail("Transaction not pending", 409);

  await logAdminAction(actor, approved ? "topup_approved" : "topup_rejected", "wallet_transaction", String(txnId),
    JSON.stringify({
      user_id: txn["user_id"], amount_usd: txn["amount"], paid_php: txn["paid_amount"], rate: txn["fx_rate"],
      fee_php: txn["fee_amount"], reference_code: txn["reference_code"], reason: reason || null,
      proof_sha256: txn["proof_sha256"] || null, received_proof_sha256: receipt["received_proof_sha256"] || null,
    }));

  await alertDecision(String(txnId), actor, approved, reason);

  const summary = topupSummary(txn);
  const title = approved ? "Top-up approved" : "Top-up rejected";
  const text = approved
    ? `Your wallet top-up has been confirmed: ${summary}.`
    : `Your wallet top-up request was rejected${reason ? `: ${reason}` : ". Please contact support"}. ` +
      `Request: ${summary}. Nothing was credited.`;
  await notify({ user_id: txn["user_id"], title, body: text, type: approved ? "success" : "warning" });
  const member = await getRow("profiles", txn["user_id"]);
  await emailUser(member?.["email"], title, text);
  return ok({ status: approved ? "approved" : "rejected" });
}

async function resolveRefund(_actor: Row, body: Payload) {
  const id = body["request_id"];
  const decision = body["decision"] === "reject" ? "rejected" : "approved";
  if (!id) return fail("Missing request_id");

  const r = await getRow("refund_requests", id);
  if (!r) return fail("not_found", 404);
  if (r["status"] !== "pending") return fail("already_resolved");

  if (body["decision"] !== "reject") {
    // Check before claiming, so a refusal leaves the request pending for the
    // admin to reject (or approve once the auction has ended).
    const txn0 = await getRow("wallet_transactions", r["original_transaction_id"]);
    if (!txn0 || txn0["user_id"] !== r["user_id"]) return fail("refund_transaction_mismatch", 409);
    const { data: pre, error: preErr } = await admin.rpc("refund_wallet_charge", {
      _txn_id: txn0["id"],
      _dry_run: true,
    });
    if (preErr) return fail(preErr.message || "refund_check_failed", 500);
    if (!(pre as Row)?.["ok"]) return fail(String((pre as Row)?.["error"] || "not_refundable"), 409);
  }

  const patch: Row = { status: decision, admin_note: body["note"] || "" };

  // Claim the request first: only the caller that flips it away from
  // "pending" is allowed to move money.
  const { data: claimed, error: claimErr } = await admin
    .from("refund_requests")
    .update(patch)
    .eq("id", id)
    .eq("status", "pending")
    .select("id");
  if (claimErr) return fail(claimErr.message || "write_failed", 500);
  if (!claimed?.length) return fail("already_resolved", 409);

  if (decision === "approved") {
    const txn = await getRow("wallet_transactions", r["original_transaction_id"]);
    // The refunded charge must belong to the person being refunded.
    if (!txn || txn["user_id"] !== r["user_id"]) return fail("refund_transaction_mismatch", 409);
    // Pays at most what is still unrefunded for that charge's auction round
    // (the automatic no-winner refund counts), under the auction row lock.
    // provider_txn_id `refund:<charge id>` stays unique per charge.
    const { data: paid, error: refundErr } = await admin.rpc("refund_wallet_charge", {
      _txn_id: txn["id"],
      _dry_run: false,
    });
    const result = (paid as Row) || {};
    if (refundErr || !result["ok"]) {
      // Nothing was paid: put the request back so the admin can decide again.
      await admin.from("refund_requests").update({ status: "pending", admin_note: r["admin_note"] ?? null }).eq("id", id);
      if (refundErr) return fail(refundErr.message || "write_failed", 500);
      return fail(String(result["error"] || "not_refundable"), 409);
    }
    await mustWrite(
      admin.from("refund_requests").update({ refund_transaction_id: result["refund_id"] ?? null }).eq("id", id),
    );
  }

  const text =
    decision === "approved"
      ? "Your refund request has been approved and credited to your wallet."
      : `Your refund request was rejected. ${body["note"] || ""}`.trim();
  const title = decision === "approved" ? "Refund approved" : "Refund rejected";
  await notify({ user_id: r["user_id"], title, body: text, type: decision === "approved" ? "success" : "warning" });
  const member = await getRow("profiles", r["user_id"]);
  await emailUser(member?.["email"], title, text);
  return ok({ ok: true, status: decision });
}

/**
 * True once the winner's payment for this auction is settled. The payment
 * record (winner_payments, set by markWinnerPaid) is the source of truth;
 * auctions.paid is also accepted for wins marked paid before that existed.
 */
async function winnerHasPaid(auctionId: string, winnerId: string): Promise<boolean> {
  const { data } = await admin
    .from("winner_payments")
    .select("status")
    .eq("auction_id", auctionId)
    .eq("user_id", winnerId)
    .eq("status", "paid")
    .limit(1);
  if ((data || []).length) return true;
  const a = await getRow("auctions", auctionId);
  return !!a?.["paid"] && a?.["winner_id"] === winnerId;
}

async function updateFulfilment(_actor: Row, body: Payload) {
  const id = body["fulfilment_id"];
  if (!id) return fail("Missing fulfilment_id");

  const f = await getRow("fulfilments", id);
  if (!f) return fail("not_found", 404);

  // The winner may enter delivery details before paying, but nothing ships
  // (or is handed over) until the win is paid.
  const nextStatus = String(body["status"] || f["status"]);
  if (nextStatus !== String(f["status"]) && nextStatus !== "pending") {
    if (!(await winnerHasPaid(String(f["auction_id"]), String(f["winner_id"])))) {
      return fail("payment_required", 409);
    }
  }

  const patch: Row = { status: nextStatus };
  if (body["carrier"] !== undefined) patch["carrier"] = body["carrier"];
  if (body["tracking_number"] !== undefined) patch["tracking_number"] = body["tracking_number"];
  if (body["notes"] !== undefined) patch["notes"] = body["notes"];
  await mustWrite(admin.from("fulfilments").update(patch).eq("id", id));

  const a = await getRow("auctions", f["auction_id"]);
  const title = a?.["title"] || "Your auction";
  const text = `Delivery update for "${title}": ${patch["status"]}${
    patch["tracking_number"] ? ` — tracking ${patch["tracking_number"]}` : ""
  }`;
  await notify({ user_id: f["winner_id"], title: "Delivery update", body: text, type: "info", auction_id: f["auction_id"] });
  const winner = await getRow("profiles", f["winner_id"]);
  await emailUser(winner?.["email"], "Delivery update", text);
  return ok({ ok: true, status: patch["status"] });
}

/**
 * Admin: set a member's password directly (for someone who can't receive the
 * reset email). Staff accounts can only be changed by a super admin, and a
 * super admin only by another super admin.
 */
async function setUserPassword(actor: Row, body: Payload) {
  const userId = body["user_id"];
  const password = typeof body["password"] === "string" ? body["password"] : "";
  if (!userId) return fail("Missing user_id");

  const target = await getUser(String(userId));
  if (!target) return fail("User not found", 404);
  const badPassword = checkNewPassword(password, String(target["email"] || ""));
  if (badPassword) return fail(badPassword, 422);
  if (target["is_super"] && !actor["is_super"]) return fail("Cannot edit a super admin", 403);
  if (isStaff(target) && !actor["is_super"]) return fail("Only a super admin can change a staff password", 403);

  // Staff: a super admin vouches for the account, so a never-accepted email
  // invitation becomes a working account; and by default they must replace
  // the password before their staff rights come back.
  const staffAccount = isStaff(target) && !target["is_super"] && target["id"] !== actor["id"];
  const forceChange = staffAccount && body["force_change"] !== false;
  const { error } = await admin.auth.admin.updateUserById(
    String(userId),
    staffAccount ? { password, email_confirm: true } : { password },
  );
  if (error) return fail(passwordRefusal(error as Row), 422);
  if (staffAccount) {
    await mustWrite(admin.from("profiles").update({ must_change_password: forceChange }).eq("id", String(userId)));
  }

  await logAdminAction(actor, "user_password_set", "user", String(userId),
    `${target["email"] || ""}${forceChange ? " (must change it at next sign-in)" : ""}`);
  await notify({
    user_id: userId,
    title: "Password changed",
    body: "An administrator set a new password for your account. If you didn't ask for this, contact support.",
    type: "warning",
  });
  return ok({ ok: true });
}

/**
 * Adds a staff member with a password the super admin chooses. Nothing is
 * emailed and nothing needs verifying: the account works as soon as it's saved.
 * Customers are never added here: they sign up themselves.
 * With force_change (the default) the staff member holds no staff rights until
 * they replace the password (see changeOwnPassword and has_role in the database).
 */
const STAFF_ADDS_PER_HOUR = 20;

/** Same rule as src/lib/passwordRule.js and the login server's GOTRUE_PASSWORD_* settings. */
function checkNewPassword(password: unknown, email: string): string | null {
  if (typeof password !== "string" || password.length < 10) return "password_too_short";
  if (new TextEncoder().encode(password).length > 72) return "password_too_long";
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return "password_needs_letter_number";
  if (password.trim().toLowerCase() === email.toLowerCase()) return "password_is_email";
  return null;
}

/** Turns the login server's refusal of a password into one of our error codes. */
function passwordRefusal(error: Row): string {
  if (error["code"] === "same_password") return "password_unchanged";
  if (error["code"] !== "weak_password") return String(error["message"] || "The password could not be saved");
  const reasons = (error["reasons"] || []) as string[];
  if (reasons.includes("length")) return "password_too_short";
  if (reasons.includes("characters")) return "password_needs_letter_number";
  return "password_leaked";
}

async function addStaff(actor: Row, body: Payload) {
  if (!actor["is_super"]) return fail("Only a super admin can add staff", 403);
  const email = String(body["email"] || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return fail("Enter a valid email address");
  const fullName = String(body["full_name"] || "").trim().replace(/\s+/g, " ").slice(0, 100);
  if (fullName.length < 2) return fail("Enter their full name");
  const password = body["password"];
  const badPassword = checkNewPassword(password, email);
  if (badPassword) return fail(badPassword, 422);
  const forceChange = body["force_change"] !== false;
  const role = await assignableRole(body["role"]);
  if (!role) return fail("Choose a role for this staff member");

  const since = new Date(Date.now() - 3_600_000).toISOString();
  const { count } = await admin.from("activity_logs").select("id", { count: "exact", head: true })
    .eq("actor_id", actor["id"]).eq("action", "staff_added").gte("created_date", since);
  if (Number(count || 0) >= STAFF_ADDS_PER_HOUR) return fail("Too many staff added in the last hour. Try again later.", 429);

  const profileFields = { full_name: fullName, must_change_password: forceChange, paused: false };
  const { data: existing } = await admin.from("profiles").select("*").eq("email", email).maybeSingle();

  if (existing) {
    if (existing["account_type"] === "staff") {
      return fail("This email is already on the staff list. Use Set password on their row instead.", 409);
    }
    const { data: auth } = await admin.auth.admin.getUserById(existing["id"]);
    // Whoever started an unconfirmed sign-up chose its password, and may not own the email.
    if (!auth?.user?.email_confirmed_at) {
      return fail("This email has an unfinished customer sign-up. Delete it in Participants, then add them again.", 409);
    }
    if (await hasPlayed(existing["id"])) {
      return fail("This customer has bids or wallet history, so they can't become staff. Use a work email instead.", 409);
    }
    const { error } = await admin.auth.admin.updateUserById(existing["id"], { password: password as string });
    if (error) return fail(passwordRefusal(error as Row), 422);
    await grantStaffAccess(existing["id"], role, profileFields);
    await logAdminAction(actor, "staff_added", "user", existing["id"], `${email}: ${role["slug"]} (was a customer)`);
    await notify({
      user_id: existing["id"],
      title: "You're now BidKita staff",
      body: `You were added to the team as ${role["name"]}. Sign in at /admin.`,
      type: "info",
    });
    return ok({ ok: true, converted: true });
  }

  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password: password as string,
    email_confirm: true, // added by a super admin: no verification email
    user_metadata: { full_name: fullName },
  });
  const userId = created?.user?.id;
  if ((error as Row | null)?.["code"] === "weak_password") return fail(passwordRefusal(error as Row), 422);
  if (error || !userId) {
    const taken = /already|registered|exists/i.test(error?.message || "");
    return fail(taken ? "An account with this email already exists." : error?.message || "The account could not be created", taken ? 409 : 500);
  }
  try {
    // The sign-up trigger makes the profile; make sure it's there, then make it staff.
    await mustWrite(admin.from("profiles").upsert({ id: userId, email }, { onConflict: "id", ignoreDuplicates: true }));
    await grantStaffAccess(userId, role, profileFields);
  } catch (e) {
    // Never leave a half-made account behind.
    await admin.auth.admin.deleteUser(userId).catch(() => null);
    await admin.from("profiles").delete().eq("id", userId);
    return fail(e instanceof Error ? e.message : "The account could not be created", 500);
  }
  await logAdminAction(actor, "staff_added", "user", userId, `${email}: ${role["slug"]}${forceChange ? "" : " (no password change asked)"}`);
  return ok({ ok: true, user_id: userId });
}

/** Does this password sign in to this email? Uses a throwaway session, then ends it. */
async function passwordWorks(email: string, password: string): Promise<boolean> {
  const url = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
  const key = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!url || !key || !service) throw new Error("password_check_unavailable");
  const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    // The service role skips the bot check, which only a browser can pass.
    headers: { apikey: key, Authorization: `Bearer ${service}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) return false;
  const session = await res.json().catch(() => null);
  if (session?.access_token) await admin.auth.admin.signOut(session.access_token, "local").catch(() => null);
  return true;
}

/**
 * A staff member replaces their own password. Required after a super admin
 * added them or set their password; it then gives their staff rights back.
 */
async function changeOwnPassword(user: Row, body: Payload) {
  if (user["role"] !== "admin") return fail("Forbidden", 403);
  if (user["paused"]) return fail("account_suspended", 403);
  const email = String(user["email"] || "");
  const current = typeof body["current_password"] === "string" ? body["current_password"] : "";
  const next = body["new_password"];
  if (!current) return fail("invalid_current_password", 400);
  const bad = checkNewPassword(next, email);
  if (bad) return fail(bad, 422);
  if (next === current) return fail("password_unchanged", 422);
  let works = false;
  try {
    works = await passwordWorks(email, current);
  } catch {
    return fail("The password check isn't available right now. Try again later.", 503);
  }
  if (!works) return fail("invalid_current_password", 400);

  const { error } = await admin.auth.admin.updateUserById(String(user["id"]), { password: next as string });
  if (error) return fail(passwordRefusal(error as Row), 422);
  await mustWrite(admin.from("profiles").update({ must_change_password: false }).eq("id", user["id"]));
  await logAdminAction(user, "staff_password_changed", "user", String(user["id"]), email);
  return ok({ ok: true });
}

/** Any bid, wallet entry or auction seat. A failed check counts as "yes". */
async function hasPlayed(userId: string) {
  const head = { count: "exact", head: true };
  const results = await Promise.all([
    admin.from("bids").select("id", head).eq("user_id", userId),
    admin.from("wallet_transactions").select("id", head).eq("user_id", userId),
    admin.from("auctions").select("id", head).contains("subscriber_ids", [userId]),
  ]);
  return results.some((r: Row) => r.error || Number(r.count || 0) > 0);
}

async function sendEmail(_actor: Row, body: Payload) {
  if (!body["to"]) return fail("Missing recipient");
  const res = await emailUser(body["to"], body["subject"] || "", body["body"] || "");
  if (res && !res.ok) {
    return fail(res.error === "smtp_not_configured" ? "Email sending isn't set up yet (SMTP not configured)" : "Email could not be sent", 502);
  }
  return ok();
}


/**
 * Email builder: sends the design on screen (saved or not) to the staff member
 * who asked, and to nobody else. Codes and links in account emails are samples.
 */
async function sendTestEmail(actor: Row, body: Payload) {
  const to = String(actor["email"] || "");
  if (!to) return fail("Your staff account has no email address");
  const raw = body["design"] || {};
  if (!Array.isArray(raw["blocks"]) || allBlocks(raw["blocks"]).length > MAX_BLOCKS || JSON.stringify(raw).length > MAX_DESIGN_BYTES) {
    return fail("This email is too large to send");
  }
  const design: EmailDesign = {
    kind: raw["kind"] === "account" ? "account" : "announcement",
    key: raw["key"] ? String(raw["key"]) : null,
    subject: String(raw["subject"] || ""),
    preview_text: String(raw["preview_text"] || ""),
    blocks: raw["blocks"].filter((b: Row) => b && typeof b === "object"),
    settings: raw["settings"] && typeof raw["settings"] === "object" ? raw["settings"] : {},
  };
  if (!design.subject.trim()) return fail("Add a subject first");
  if (!SITE_URL) return fail("Email sending isn't set up yet (SITE_URL not configured)", 502);

  const fullName = String(actor["full_name"] || "").trim();
  const email = renderEmail(design, {
    siteUrl: SITE_URL,
    vars: { first_name: fullName.split(/\s+/)[0] || "", full_name: fullName, email: to, new_email: "new.address@example.com" },
    auctions: await designAuctions(design),
    ...(design.kind === "account" ? { code: "123456", confirmUrl: `${SITE_URL}/` } : { unsubscribeUrl: `${SITE_URL}/unsubscribe` }),
  });
  const res = await sendMail(to, `[Test] ${email.subject}`, email.text, email.html);
  if (!res.ok) {
    console.error(`test email failed: ${res.error}`);
    return fail(res.error === "smtp_not_configured" ? "Email sending isn't set up yet (SMTP not configured)" : "Email could not be sent", 502);
  }
  return ok({ ok: true, to });
}

/**
 * The scheduled tick (and any viewer's list sync): starts due auctions, ends
 * expired ones, invoices winners and notifies them. It never reopens an ended
 * auction: when nothing is left open or live it only logs queue.empty.
 */
export async function finalizeAuctions() {
  const { data: auctions } = await admin
    .from("auctions")
    .select("*")
    .in("status", ["open", "live"])
    .order("updated_date", { ascending: false })
    .limit(500);
  const ids: string[] = [];
  let closed = 0;

  for (const a of (auctions || []) as Row[]) {
    const next = await ensureAuctionState(a);
    if (next["status"] !== a["status"]) {
      ids.push(a["id"]);
      if (["ended", "voided", "voiding"].includes(next["status"])) closed++;
    }
  }

  // Only on the tick that closed the last one, not every minute after.
  if (closed > 0) {
    const { count } = await admin
      .from("auctions")
      .select("id", { count: "exact", head: true })
      .in("status", ["open", "live"]);
    if ((count || 0) === 0) await logLifecycle("queue.empty", null, "system", null, { closed });
  }

  // Automatic hold release: expired retry windows and holds left on rounds that
  // are no longer live are freed on every tick.
  let holds: Row = null;
  try {
    const { data } = await admin.rpc("release_expired_holds");
    holds = data ?? null;
  } catch {
    holds = null;
  }

  // Proof-image housekeeping, once an hour (minute 7) per instance.
  const now = Date.now();
  if (new Date(now).getUTCMinutes() === 7 && now - lastProofCleanup > 30 * 60_000) {
    lastProofCleanup = now;
    try {
      await cleanupTopupProofs();
    } catch {
      /* housekeeping must never break the tick */
    }
  }

  return { finalized: ids.length, ids, holds, at: new Date().toISOString() };
}

/** Admin: open -> live now (instead of waiting for the first join / schedule). */
async function startAuction(actor: Row, body: Payload) {
  const auctionId = body["auction_id"];
  if (!auctionId) return fail("Missing auction_id");
  const a = await getRow("auctions", auctionId);
  if (!a) return fail("not_found", 404);
  if (a["status"] !== "open" || a["start_time"]) return fail(`This auction is already ${a["status"]}.`, 409);

  const now = Date.now();
  const patch = {
    status: "live",
    start_time: new Date(now).toISOString(),
    end_time: new Date(now + Number(a["duration_minutes"] || 5) * 60000).toISOString(),
  };
  const { data: started } = await admin
    .from("auctions")
    .update(patch)
    .eq("id", auctionId)
    .eq("status", "open")
    .is("start_time", null)
    .select("*");
  if (!started?.length) return fail("This auction was started by someone else.", 409);

  await logLifecycle("auction.started", started[0], "admin", actor, { trigger: "manual" });
  return ok({ auction: started[0] });
}

/** Admin: close one live auction immediately through the normal settlement path. */
async function closeAuction(actor: Row, body: Payload) {
  const auctionId = body["auction_id"];
  if (!auctionId) return fail("Missing auction_id");
  const auction = await getRow("auctions", auctionId);
  if (!auction) return fail("not_found", 404);
  if (auction["status"] !== "live") return fail("Only a live auction can be closed", 409);

  // Below the minimum there can be no winner: end the round as "no winner"
  // and refund everyone in full, exactly like the timer would.
  const quota = closeQuota(auction);
  if (quota > 0) {
    const active = await activeParticipants(auction);
    if (active < quota) {
      const refund = await voidRoundWithRefund(auction, {
        reason: "not_enough_participants",
        source: "admin",
        actor,
        event: "admin_end_below_minimum",
        details: { active, needed: quota },
      });
      if (!refund) return fail("This auction was closed by someone else.", 409);
      return ok({
        auction_id: auction["id"],
        status: "voided",
        winner_id: null,
        no_winner: true,
        reason: "not_enough_participants",
        active,
        needed: quota,
        refund,
      });
    }
  }

  const settled = await settleAuction(auction, "admin", actor);
  return ok({
    auction_id: settled["id"],
    status: settled["status"],
    winner_id: settled["winner_id"] || null,
    winning_amount: Number(settled["current_price"] || 0),
  });
}

const FULFILMENT_DONE = ["delivered", "collected", "confirmed", "cancelled"];

/**
 * Why this ended round cannot be relaunched yet, or null. A won round must be
 * settled first: no payment request still pending, and every paid win's
 * delivery / pickup finished (or cancelled).
 */
async function relaunchBlocker(a: Row): Promise<string | null> {
  if (a["status"] !== "ended" || !a["winner_id"]) return null;
  const round = Number(a["round"] || 1);
  const { data: payments } = await admin
    .from("winner_payments")
    .select("user_id, status")
    .eq("auction_id", a["id"])
    .eq("round", round);
  const list = (payments || []) as Row[];
  if (list.some((p) => p["status"] === "pending")) {
    return "The winner's payment is still pending. Mark it paid or void the win first.";
  }
  for (const p of list.filter((x) => x["status"] === "paid")) {
    const { data: orders } = await admin
      .from("fulfilments")
      .select("status, round")
      .eq("auction_id", a["id"])
      .eq("winner_id", p["user_id"]);
    const order = ((orders || []) as Row[]).find((o) => o["round"] == null || Number(o["round"]) === round);
    if (!order) return "The winner has paid but has not chosen delivery or pickup yet. Finish the fulfilment first.";
    if (!FULFILMENT_DONE.includes(order["status"])) {
      return "The winner's delivery or pickup is not finished yet. Complete the fulfilment first.";
    }
  }
  return null;
}

/**
 * Admin: an ended or cancelled auction goes back to Open as the next round on
 * the same row. The finished round stays in auction_rounds, its bids are
 * archived and its payments are keyed by round, so nothing of it is lost.
 * Two clicks at once: only the first applies, the second gets 409.
 */
async function relaunchAuction(actor: Row, body: Payload) {
  const auctionId = body["auction_id"];
  if (!auctionId) return fail("Missing auction_id");
  const a = await getRow("auctions", auctionId);
  if (!a) return fail("not_found", 404);
  if (a["status"] !== "ended" && a["status"] !== "voided") {
    return fail(`Only an ended or cancelled auction can be relaunched (this one is ${a["status"]}).`, 409);
  }
  const blocker = await relaunchBlocker(a);
  if (blocker) return fail(blocker, 422);

  const round = Number(a["round"] || 1);
  await recordRound(a, a["status"] === "voided" ? "voided" : a["winner_id"] ? "won" : "no_winner");

  const { data: relaunched } = await admin
    .from("auctions")
    .update({
      status: "open",
      start_time: null,
      end_time: null,
      scheduled_start_time: null,
      winner_id: null,
      winner_name: null,
      winner_notified: false,
      paid: false,
      highest_bidder_id: null,
      current_price: Number(a["start_price"] || 0),
      subscriber_ids: [],
      round: round + 1,
      restart_count: 0,
      relaunch_count: Number(a["relaunch_count"] || 0) + 1,
      void_reason: null,
      void_note: null,
      voided_at: null,
    })
    .eq("id", auctionId)
    .eq("status", a["status"])
    .eq("round", round)
    .select("*");
  if (!relaunched?.length) return fail("This auction was already relaunched.", 409);

  // A clean leaderboard for the new round; the old bids stay for history.
  await admin.from("bids").update({ archived: true }).eq("auction_id", auctionId).eq("archived", false);

  await logLifecycle("auction.relaunched", relaunched[0], "admin", actor, { from_round: round, to_round: round + 1 });
  return ok({ auction: relaunched[0] });
}

/** Admin: an ended or cancelled auction leaves the active list (read-only). */
async function archiveAuction(actor: Row, body: Payload) {
  const auctionId = body["auction_id"];
  if (!auctionId) return fail("Missing auction_id");
  const a = await getRow("auctions", auctionId);
  if (!a) return fail("not_found", 404);
  if (a["status"] !== "ended" && a["status"] !== "voided") {
    return fail(`Only an ended or cancelled auction can be archived (this one is ${a["status"]}).`, 409);
  }
  const { data: archived } = await admin
    .from("auctions")
    .update({ status: "archived", featured: false, featured_order: 0 })
    .eq("id", auctionId)
    .eq("status", a["status"])
    .select("*");
  if (!archived?.length) return fail("This auction changed in the meantime. Refresh and try again.", 409);

  await logLifecycle("auction.archived", archived[0], "admin", actor, { from: a["status"] });
  return ok({ auction: archived[0] });
}


/* --------------------------- winner payments --------------------------- */

/** Winner (or admin) reads a payment request by its link token or auction id. */
async function winnerPayment(user: Row, body: Payload) {
  const token = body["token"] ? String(body["token"]) : null;
  const auctionId = body["auction_id"] ? String(body["auction_id"]) : null;
  if (!token && !auctionId) return fail("Missing token");

  let q = admin.from("winner_payments").select("*");
  q = token ? q.eq("token", token) : q.eq("auction_id", auctionId!).eq("user_id", user["id"]);
  const { data } = await q.order("created_date", { ascending: false }).limit(1);
  const p = (data || [])[0] as Row | undefined;
  if (!p) return fail("not_found", 404);
  if (p["user_id"] !== user["id"] && user["role"] !== "admin") return fail("Forbidden", 403);

  const a = await getRow("auctions", p["auction_id"]);
  return ok({
    payment: {
      id: p["id"],
      token: p["token"],
      amount: Number(p["amount"] || 0),
      status: p["status"],
      round: p["round"],
      paid_at: p["paid_at"] || null,
      paid_reference: p["paid_reference"] || null,
      created_date: p["created_date"],
    },
    auction: a
      ? {
          id: a["id"],
          title: a["title"],
          image_url: a["image_url"] || null,
          mode: a["mode"] || "highest",
          end_time: a["end_time"] || null,
          market_price: a["market_price"] != null ? Number(a["market_price"]) : null,
          // Closest to Price: the number that won (it only decides who wins;
          // the amount due is the selling price). Only for the current winner.
          winning_number:
            isClosest(a) && a["winner_id"] === p["user_id"] && Number(a["round"] || 1) === Number(p["round"] || 1)
              ? Number(a["current_price"] || 0)
              : null,
        }
      : null,
  });
}

/** Member: wallet total, reserved (escrow) funds and what is actually spendable. */
async function walletExposure(user: Row, _body: Payload) {
  const total = await getConfirmedBalance(user["id"]);
  const available = await availableBalance(user["id"]);
  const { data } = await admin
    .from("bid_holds")
    .select("auction_id, round, amount, status, reason, retry_until")
    .eq("user_id", user["id"])
    .eq("status", "held")
    .limit(100);
  const holds = (data || []) as Row[];
  return ok({
    balance: total,
    available,
    held: Math.round((total - available) * 100) / 100,
    holds,
  });
}

/**
 * Admin: one page of wins and whether each manual payment has been collected.
 *   payload: { page, pageSize, status, auction_id, search }
 *   search matches the auction title, the winner name / email, the pay token or the paid reference.
 *   -> { payments, total, page, pageSize, pageCount }
 */
async function listWinnerPayments(_actor: Row, body: Payload) {
  const page = Math.max(1, Number(body["page"]) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(body["pageSize"]) || 25));
  const search = String(body["search"] || "").replace(/[%,()*\\"]/g, " ").trim();

  let q = admin.from("winner_payments").select("*", { count: "exact" }).order("created_date", { ascending: false });
  if (body["status"] && body["status"] !== "all") q = q.eq("status", String(body["status"]));
  if (body["auction_id"]) q = q.eq("auction_id", String(body["auction_id"]));
  if (search) {
    // Title and name live on other tables: resolve them to ids first (bounded lookups).
    const [{ data: aRows }, { data: uRows }] = await Promise.all([
      admin.from("auctions").select("id").ilike("title", `%${search}%`).limit(1000),
      admin.from("profiles").select("id").or(`full_name.ilike.%${search}%,email.ilike.%${search}%`).limit(1000),
    ]);
    const parts = [`token.ilike.%${search}%`, `paid_reference.ilike.%${search}%`];
    const aIds = (aRows || []).map((r: Row) => r["id"]);
    const uIds = (uRows || []).map((r: Row) => r["id"]);
    if (aIds.length) parts.push(`auction_id.in.(${aIds.join(",")})`);
    if (uIds.length) parts.push(`user_id.in.(${uIds.join(",")})`);
    q = q.or(parts.join(","));
  }
  const from = (page - 1) * pageSize;
  const { data, count, error } = await q.range(from, from + pageSize - 1);
  if (error) return fail(error.message, 500);
  const total = Number(count || 0);
  return ok({ payments: data || [], total, page, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)) });
}

/** Admin: mark a win as paid outside the wallet (bank transfer, cash, link). */
async function markWinnerPaid(actor: Row, body: Payload) {
  const id = body["payment_id"];
  if (!id) return fail("Missing payment_id");
  const { data } = await admin
    .from("winner_payments")
    .update({
      status: "paid",
      paid_at: new Date().toISOString(),
      paid_reference: body["reference"] ? String(body["reference"]) : null,
      note: body["note"] ? String(body["note"]) : null,
    })
    .eq("id", id)
    .eq("status", "pending")
    .select("*");
  const p = (data || [])[0] as Row | undefined;
  if (!p) return fail("not_pending", 409);

  await admin.from("auctions").update({ paid: true }).eq("id", p["auction_id"]);
  // Payment collected outside the wallet: the escrow hold is no longer needed.
  await releaseUserHold(String(p["auction_id"]), Number(p["round"] || 1), String(p["user_id"]), "payment_received");
  await notify({
    user_id: p["user_id"],
    title: "Payment received",
    body: "Your payment was confirmed. We will contact you about delivery.",
    type: "success",
    auction_id: p["auction_id"],
  });
  await logAdminAction(actor, "winner_payment_paid", "winner_payment", String(p["id"]), `${p["amount"]}`);
  return ok({ payment: p });
}

/**
 * Admin: void an unpaid win and promote the runner-up once. The promoted
 * runner-up gets their own payment link; if there is nobody left the auction
 * closes without a winner.
 */
async function voidWin(actor: Row, body: Payload) {
  const id = body["payment_id"];
  if (!id) return fail("Missing payment_id");
  const { data } = await admin
    .from("winner_payments")
    .update({ status: "void", note: body["note"] ? String(body["note"]) : null })
    .eq("id", id)
    .eq("status", "pending")
    .select("*");
  const p = (data || [])[0] as Row | undefined;
  if (!p) return fail("not_pending", 409);

  const a = await getRow("auctions", p["auction_id"]);
  if (!a) return fail("not_found", 404);
  await releaseUserHold(String(p["auction_id"]), Number(p["round"] || 1), String(p["user_id"]), "win_voided");

  // Everyone who already had a payment request for this round is skipped, so a
  // win is only ever offered once per participant.
  const { data: previous } = await admin
    .from("winner_payments")
    .select("user_id")
    .eq("auction_id", a["id"])
    .eq("round", Number(a["round"] || 1));
  const excluded = new Set<string>((previous || []).map((r: Row) => String(r["user_id"])));

  const runnerUp = await findRunnerUp(a, excluded);
  const patch: Row = { paid: false, winner_id: runnerUp?.userId || null };
  if (runnerUp) {
    // current_price keeps the winning number (Closest to Price) or bid (Highest
    // bid) for display; what is due is the selling price or that bid.
    patch["current_price"] = runnerUp.amount;
    if (isClosest(a)) patch["highest_bidder_id"] = runnerUp.userId;
    const due = isClosest(a) ? Number(a["target_price"] || 0) : runnerUp.amount;
    const payment = await ensureWinnerPayment(
      { ...a, round: Number(a["round"] || 1) },
      runnerUp.userId,
      due,
    );
    const winner = await getRow("profiles", runnerUp.userId);
    patch["winner_name"] =
      winner?.["full_name"] || (winner?.["email"] ? String(winner["email"]).split("@")[0] : "Winner");
    const link = payment?.["token"] ? `/pay/${payment["token"]}` : null;
    const text = winText(a, isClosest(a) ? runnerUp.amount : null, Number(payment?.["amount"] ?? due)) +
      (link ? ` Complete your payment here: ${link}` : "");
    await notify({
      user_id: runnerUp.userId,
      title: "You won the auction! 🎉",
      body: text,
      type: "announcement",
      auction_id: a["id"],
    });
    await emailUser(winner?.["email"], "You won the auction! 🎉", text);
  } else {
    patch["winner_name"] = null;
    patch["winner_notified"] = false;
  }
  await mustWrite(admin.from("auctions").update(patch).eq("id", a["id"]));

  // Every offer voided, nobody left: the round has no winner after all. Fix the
  // round history (it said "won", which made refund_wallet_charge refuse every
  // refund request for this round) and, for Closest to Price, refund everyone
  // in full like a round with no unique number. Only for the auction's current
  // round: refund_auction_round always works on that one.
  let refund: Row = null;
  const round = Number(p["round"] || 1);
  if (!runnerUp && round === Number(a["round"] || 1)) {
    await admin
      .from("auction_rounds")
      .update({ outcome: "no_winner", winner_id: null, winner_name: null, payment_id: null })
      .eq("auction_id", a["id"])
      .eq("round", round)
      .eq("outcome", "won");
    if (isClosest(a)) {
      refund = await refundRound(
        a,
        "all_winners_voided",
        `"${a["title"]}" ended without a sale: no winner completed payment. Your entry fee and every number fee were refunded to your wallet.`,
      );
    }
  }

  await logAdminAction(actor, "winner_payment_void", "winner_payment", String(p["id"]), String(runnerUp?.userId || "no_runner_up"));
  return ok({ promoted: runnerUp?.userId || null, amount: runnerUp?.amount ?? null, ...(refund ? { refund } : {}) });
}

/**
 * Next best bidder for the round, ignoring anyone already offered the win.
 * Closest to Price: the next-highest unique (never cancelled) number below the
 * selling price; cancelled numbers never win. Highest bid: the next-highest bid.
 */
async function findRunnerUp(a: Row, excluded: Set<string>): Promise<{ userId: string; amount: number } | null> {
  const round = Number(a["round"] || 1);
  let q = admin
    .from("bids")
    .select("user_id, amount, created_date, burned")
    .eq("auction_id", a["id"])
    .eq("round", round)
    .eq("archived", false);
  if (isClosest(a)) q = q.eq("burned", false).lt("amount", Number(a["target_price"] || 0));
  const { data } = await q.order("amount", { ascending: false }).order("created_date", { ascending: true });

  const row = ((data || []) as Row[]).find((r) => !excluded.has(String(r["user_id"])));
  return row ? { userId: String(row["user_id"]), amount: Number(row["amount"]) } : null;
}

/** Admin: cancel a round and refund every participant exactly once. */
async function voidAuction(actor: Row, body: Payload) {
  const auctionId = body["auction_id"];
  if (!auctionId) return fail("Missing auction_id");
  const a = await getRow("auctions", auctionId);
  if (!a) return fail("not_found", 404);
  if (!["open", "live"].includes(a["status"])) {
    return fail("Only an open or live auction can be cancelled", 409);
  }
  const refund = await voidRoundWithRefund(a, {
    reason: "cancelled_by_admin",
    source: "admin",
    actor,
    fromStatuses: ["open", "live"],
    details: body["reason"] ? { note: String(body["reason"]) } : {},
  });
  if (!refund) return fail("This auction was changed by someone else.", 409);
  return ok({ refund });
}

/**
 * Anti-collusion review: IP addresses used by more than one account in one
 * auction round, with the accounts involved. A flag for review, never a block.
 */
async function auctionIpFlags(_actor: Row, body: Payload) {
  const auctionId = body["auction_id"];
  if (!auctionId) return fail("Missing auction_id");
  const { data, error } = await admin.rpc("auction_shared_ips", {
    _auction_id: auctionId,
    _round: body["round"] != null ? Number(body["round"]) : null,
  });
  if (error) return fail(error.message, 500);
  const rows = (data || []) as Row[];
  const ids = [...new Set(rows.flatMap((r) => (r["user_ids"] || []) as string[]))];
  const names: Record<string, string> = {};
  if (ids.length) {
    const { data: people } = await admin
      .from("profiles")
      .select("id, full_name, email")
      .in("id", ids);
    for (const p of (people || []) as Row[]) {
      names[String(p["id"])] = String(p["full_name"] || p["email"] || p["id"]);
    }
  }
  return ok({ flags: rows, names });
}

/** Any signed-in viewer can nudge every auction's clock forward (list pages). */
async function syncAuctions(_user: Row, _body: Payload) {
  return ok(await finalizeAuctions());
}


const MEMBER_HANDLERS: Record<string, (user: Row, body: Payload) => Promise<Result>> = {
  joinAuction,
  placeBid,
  auctionBidState,
  auctionFreeNumber,
  auctionNumberPool,


  buyBidCredits,
  syncAuction,
  syncAuctions,

  topup,
  topupProofUploadUrl,
  requestRefund,
  claimFulfilment,
  winnerPayment,
  walletExposure,
};


/**
 * Business overview for the admin Overview screen. All aggregation happens in
 * Postgres (admin_dashboard) so the browser never downloads raw ledgers.
 */
async function adminDashboard(_actor: Row, body: Payload) {
  const days = Math.min(Math.max(Number(body["days"]) || 30, 1), 365);
  const to = new Date();
  to.setHours(23, 59, 59, 999);
  const from = new Date(to);
  from.setDate(from.getDate() - (days - 1));
  from.setHours(0, 0, 0, 0);

  const { data, error } = await admin.rpc("admin_dashboard", {
    _from: from.toISOString(),
    _to: new Date(to.getTime() + 1).toISOString(),
  });
  if (error) return fail(error.message, 500);
  return ok({ days, ...(data || {}) });
}

/** Capabilities the signed-in staff member holds (drives the admin UI). */
async function myAdminCapabilities(actor: Row) {
  const isAdmin = actor["role"] === "admin";
  if (!isAdmin) return ok({ is_admin: false, capabilities: [], is_super: false, staff_role: null });
  const { data, error } = await admin.rpc("my_admin_capabilities_for", { _user_id: actor["id"] });
  if (error) return fail(error.message, 500);
  return ok({ is_admin: true, capabilities: data || [], is_super: !!actor["is_super"], staff_role: actor["staff_role"] || null });
}

/** Full role hierarchy + capability matrix for the Roles & access screen. */
async function listRoleAccess() {
  const [caps, roles, grants] = await Promise.all([
    admin.from("admin_capabilities").select("*").order("sort_order"),
    admin.from("roles").select("*").order("level", { ascending: false }),
    admin.from("role_capabilities").select("role_id, capability_key, allowed"),
  ]);
  if (caps.error || roles.error || grants.error) {
    return fail((caps.error || roles.error || grants.error)!.message, 500);
  }
  return ok({ capabilities: caps.data || [], roles: roles.data || [], grants: grants.data || [] });
}

/** Save a role's rank and which admin actions it may perform. */
async function saveRoleAccess(actor: Row, body: Payload) {
  if (!actor["is_super"]) return fail("Only a super admin can change roles", 403);
  const roleId = body["role_id"];
  if (!roleId) return fail("Missing role_id");
  const role = await getRow("roles", roleId);
  if (!role) return fail("not_found", 404);

  if (body["level"] != null) {
    const level = Math.min(Math.max(Number(body["level"]) || 0, 0), 100);
    await mustWrite(admin.from("roles").update({ level }).eq("id", roleId));
  }

  const grants = body["capabilities"];
  if (grants && typeof grants === "object") {
    const { data: known } = await admin.from("admin_capabilities").select("key");
    const valid = new Set((known || []).map((c: Row) => String(c.key)));
    const rows = Object.entries(grants as Record<string, unknown>)
      .filter(([key]) => valid.has(key))
      .map(([key, allowed]) => ({ role_id: roleId, capability_key: key, allowed: !!allowed }));
    if (rows.length) {
      const { error } = await admin.from("role_capabilities").upsert(rows, { onConflict: "role_id,capability_key" });
      if (error) return fail(error.message, 500);
    }
  }

  await logAdminAction(actor, "role_access_updated", "role", String(roleId), String(role["name"] || ""));
  return listRoleAccess();
}

/** Admin → System: is the Telegram channel connected, and when did it last get an alert. */
async function telegramStatus() {
  return ok(await tgStatus());
}

/** Admin → System: post a test message to the channel. */
async function telegramTest(actor: Row) {
  if (!tgConfigured()) return fail("Telegram alerts aren't set up on the server yet");
  const sent = await tgTest();
  if (!sent.ok) return fail(sent.error || "Couldn't reach Telegram", 502);
  await logAdminAction(actor, "telegram_test_sent", "system", "telegram");
  return ok();
}

const ADMIN_HANDLERS: Record<string, (actor: Row, body: Payload) => Promise<Result>> = {
  adminDashboard,
  updateUser,
  setUserPassword,
  pauseUser,
  grantBidCredits,

  deleteUser,
  resolveVerification,
  approveTopup,
  topupReceiptUploadUrl,
  topupProofUrl,
  telegramStatus,
  telegramTest,
  setTopupRate,
  paymentCredentialStatus,
  setPaymentCredential,
  resolveRefund,
  updateFulfilment,
  addStaff,
  setStaffRole,
  removeStaffAccess,
  sendEmail,
  sendTestEmail,
  emailAudience,
  sendCampaign,
  cancelCampaign,
  createTestAuction,
  reconcileAuctionPayments,
  testModeStatus,
  stopTestAuctions,
  deleteTestData,
  getParticipantFile,
  listWinnerPayments,
  markWinnerPaid,
  voidWin,
  voidAuction,
  auctionIpFlags,
  startAuction,
  closeAuction,
  relaunchAuction,
  archiveAuction,
  listRoleAccess,
  saveRoleAccess,
};

/**
 * Which capability each admin action requires. The database decides whether the
 * signed-in staff role holds it (public.has_admin_capability).
 */
const ACTION_CAPABILITY: Record<string, string> = {
  adminDashboard: "dashboard.view",
  listUsers: "users.view",
  getParticipantFile: "users.view",
  auctionIpFlags: "users.view",
  updateUser: "users.edit",
  setUserPassword: "users.edit",
  resolveVerification: "users.verify",
  pauseUser: "users.suspend",
  deleteUser: "users.delete",
  addStaff: "users.invite",
  setStaffRole: "roles.manage",
  removeStaffAccess: "roles.manage",
  grantBidCredits: "credits.grant",
  approveTopup: "payments.approve",
  topupReceiptUploadUrl: "payments.approve",
  topupProofUrl: "payments.approve",
  telegramStatus: "system.manage",
  telegramTest: "system.manage",
  setTopupRate: "fx.manage",
  paymentCredentialStatus: "payments.approve",
  setPaymentCredential: "payments.approve", // and super admin, checked in the handler
  resolveRefund: "refunds.resolve",
  listWinnerPayments: "finance.view",
  markWinnerPaid: "winners.manage",
  voidWin: "winners.manage",
  updateFulfilment: "fulfilment.manage",
  sendEmail: "messaging.send",
  sendTestEmail: "messaging.send",
  emailAudience: "messaging.send",
  sendCampaign: "messaging.send",
  cancelCampaign: "messaging.send",
  voidAuction: "auctions.void",
  startAuction: "auctions.manage",
  closeAuction: "auctions.manage",
  relaunchAuction: "auctions.manage",
  archiveAuction: "auctions.manage",
  createTestAuction: "auctions.testmode",
  reconcileAuctionPayments: "auctions.testmode",
  testModeStatus: "auctions.testmode",
  stopTestAuctions: "auctions.testmode",
  deleteTestData: "auctions.testmode",
  finalizeAuctions: "auctions.manage",
  listRoleAccess: "roles.manage",
  saveRoleAccess: "roles.manage",
};

async function allowedTo(userId: string, capability: string) {
  const { data, error } = await admin.rpc("has_admin_capability", { _user_id: userId, _key: capability });
  if (error) return false;
  return data === true;
}


/** What members can't do while maintenance mode is on. */
const PAUSED_IN_MAINTENANCE = new Set(["joinAuction", "placeBid", "buyBidCredits"]);

/** Maintenance mode (admin → System or Settings). */
async function inMaintenance() {
  const { data } = await admin.from("site_settings").select("maintenance_mode").eq("key", "global").maybeSingle();
  return (data as Row)?.["maintenance_mode"] === true;
}

export async function runBackendFunction(
  name: string,
  payload: Payload,
  userId: string,
  ctx: RequestContext = {},
): Promise<Result> {
  const fetched = await getUser(userId);
  if (!fetched) return fail("Unauthorized", 401);
  // Callers without a context (internal jobs) are treated as confirmed.
  const user = { ...fetched, email_confirmed: ctx.emailConfirmed !== false };

  const memberHandler = MEMBER_HANDLERS[name];
  if (memberHandler) {
    if (PAUSED_IN_MAINTENANCE.has(name) && (await inMaintenance())) return fail("maintenance_mode", 503);
    if (name !== "placeBid" && name !== "joinAuction") return memberHandler(user, payload);

    // Anti-collusion: joining or submitting needs a confirmed email address.
    if (!user["email_confirmed"]) return fail("email_not_verified", 403);

    // Every bid/join attempt is audited with its latency, outcome and reason so
    // rare inconsistencies can be reconstructed after the fact.
    const startedAt = Date.now();
    const auctionId = payload["auction_id"] || null;
    const before = auctionId ? await getRow("auctions", auctionId) : null;
    let result: Result;
    let thrown: unknown = null;
    try {
      result = await memberHandler(user, payload);
    } catch (e) {
      thrown = e;
      result = fail(e instanceof Error ? e.message : "unhandled_error", 500);
    }

    const reason = result.status >= 400 || result.data["error"] ? String(result.data["error"] || "error") : null;
    const cls = thrown ? { outcome: "error", severity: "error" } : classify(reason);
    const after = auctionId ? await getRow("auctions", auctionId) : null;
    const priceBefore = Number(before?.["current_price"] || 0);
    const priceAfter = Number(after?.["current_price"] || 0);
    // A price that moves backwards can only be a concurrency defect.
    const regression = priceAfter < priceBefore;

    await logBidEvent({
      auction_id: auctionId,
      user_id: user["id"],
      event: name === "placeBid" ? "bid" : "join",
      outcome: cls.outcome,
      reason,
      mode: before?.["mode"] || null,
      amount: payload["amount"] != null ? Number(payload["amount"]) : null,
      price_before: priceBefore,
      price_after: priceAfter,
      round: before ? Number(before["round"] || 1) : null,
      latency_ms: Date.now() - startedAt,
      severity: regression ? "error" : cls.severity,
      details: {
        ...(regression ? { anomaly: "price_regression" } : {}),
        ...(result.data["burned"] ? { burned: true } : {}),
        status: result.status,
        auction_status: after?.["status"] || null,
        seats: after ? (after["subscriber_ids"]?.length || 0) : null,
        ip: ctx.ip || null,
      },
    });

    // Anti-collusion: every accepted join / number is logged with its IP, so
    // accounts sharing an IP inside one auction can be flagged for review.
    if (auctionId && ctx.ip && !reason && !thrown) {
      try {
        await admin.from("auction_ip_log").insert({
          auction_id: auctionId,
          round: Number(after?.["round"] || before?.["round"] || 1),
          user_id: user["id"],
          ip: ctx.ip,
          action: name === "placeBid" ? "bid" : "join",
          user_agent: ctx.userAgent || null,
        });
      } catch {
        /* logging must never break the bid */
      }
    }

    return result;
  }

  if (name === "myAdminCapabilities") return myAdminCapabilities(user);

  // The one thing a staff member can do while a password change is due.
  if (name === "changeOwnPassword") return changeOwnPassword(user, payload);

  if (name === "listUsers" || ADMIN_HANDLERS[name] || name === "finalizeAuctions") {
    if (user["role"] !== "admin") return fail("Forbidden", 403);
    if (user["paused"]) return fail("account_suspended", 403);
    if (user["must_change_password"] && !user["is_super"]) return fail("password_change_required", 403);

    // The role hierarchy in the database decides which admin actions this
    // staff member may perform. Super admins hold every capability.
    const capability = ACTION_CAPABILITY[name];
    if (capability && !(await allowedTo(user["id"], capability))) {
      return fail(`Your role cannot perform this action (${capability})`, 403);
    }

    // A write that the database rejects must surface as a failure, never as
    // a silent success the screen reports as "saved".
    try {
      if (name === "listUsers") return listUsers(user, payload);
      if (name === "finalizeAuctions") return ok(await finalizeAuctions());
      return await ADMIN_HANDLERS[name]!(user, payload);
    } catch (e) {
      return fail(e instanceof Error ? e.message : "write_failed", 500);
    }
  }


  return fail(`Unknown function: ${name}`, 404);
}
