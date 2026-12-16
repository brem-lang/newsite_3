import React, { useEffect, useRef, useState } from "react";
import { Link, getRouteApi } from "@tanstack/react-router";
import { useAuth } from "@/lib/AuthContext";
import { useQueryClient } from "@tanstack/react-query";
import { useLiveAuction, useAuctionActions } from "@/lib/queries/auctions";
import { accountKeys } from "@/lib/queries/keys";
import { Users, Clock, TrendingUp, ArrowLeft, AlertTriangle, Trophy, Zap } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useI18n } from "@/lib/i18n";
import { useCurrency, Money, formatMoney } from "@/lib/currency";
import { effectiveStatus, timeRemaining, isSubscribed, formatDuration, formatCountdown, isClosestMode, validClosestAmount, maxOpenNumber, closeQuota, startHint, statusBadgeOf, STATUS_TONE_CLS, voidKind } from "@/lib/auction";
import VoidedNotice from "@/components/auction/VoidedNotice";
import { useWallet } from "@/lib/useWallet";
import { useNow, useRerenderAt } from "@/lib/useNow";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import AuctionGallery from "@/components/auction/AuctionGallery";
import MyBidsCard from "@/components/auction/MyBidsCard";
import CountdownRing from "@/components/auction/CountdownRing";
import BidPanel from "@/components/auction/BidPanel";
import SealedBidPanel from "@/components/auction/SealedBidPanel";
import BidPaceMeter from "@/components/auction/BidPaceMeter";
import ActivityFeed from "@/components/auction/ActivityFeed";
import Leaderboard from "@/components/auction/Leaderboard";
import AuctionChat from "@/components/auction/AuctionChat";
import VerificationNotice from "@/components/auction/VerificationNotice";
import { MaintenanceNotice } from "@/components/MaintenanceNotice";
import { markMaintenance, useMaintenance } from "@/lib/queries/config";
import { needsVerification } from "@/lib/verification";
import WinnerCelebration from "@/components/auction/WinnerCelebration";
import WatchShareBar from "@/components/auction/WatchShareBar";
import WinnerClaim from "@/components/auction/WinnerClaim";
import WinnerAnnouncement, { ParticipantQuota } from "@/components/auction/WinnerAnnouncement";
import AuctionTimeline from "@/components/auction/AuctionTimeline";
import MobileAuctionDetail from "@/components/auction/MobileAuctionDetail";
import JoinConfirmDialog from "@/components/auction/JoinConfirmDialog";

const route = getRouteApi("/_app/auction/$id");

export default function AuctionDetail() {
  const { id } = route.useParams();
  const { t, dir } = useI18n();
  const { symbol } = useCurrency();
  const { user } = useAuth();
  const { balance, refresh: refreshWallet } = useWallet(user?.id);
  const isMobile = useMediaQueryLess640();

  const {
    auction,
    bids,
    bidsPending,
    bidState,
    isPending,
    error,
    reloadBidState: loadBidState,
    refreshAll,
  } = useLiveAuction(id);
  const actions = useAuctionActions(id, user?.id);
  const qc = useQueryClient();
  const actionLoading = actions.join.isPending || actions.placeBid.isPending;
  // Empty until the player types (or, in highest-bid mode, the next minimum fills it).
  const [bidAmount, setBidAmount] = useState("");
  const [maxBid, setMaxBid] = useState(0);
  const [watched, setWatched] = useState(false);
  const [outbid, setOutbid] = useState(false);
  const [joinConfirm, setJoinConfirm] = useState(false);
  const prevHighest = useRef(null);
  const autoGuard = useRef(null);
  const pendingBidKey = useRef(null);
  const hittingBid = useRef(false);

  // The page only needs to re-render when a live auction's clock runs out (its
  // status may flip). The per-second countdown lives in the leaf components.
  useRerenderAt(auction?.status === "live" && auction?.end_time ? new Date(auction.end_time).getTime() : 0);

  // Lock page scroll while the no-scroll mobile console is shown.
  useEffect(() => {
    if (!isMobile) return;
    const html = document.documentElement;
    const body = document.body;
    const prevH = html.style.overflow;
    const prevB = body.style.overflow;
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    return () => {
      html.style.overflow = prevH;
      body.style.overflow = prevB;
    };
  }, [isMobile]);

  // The signed-in profile (from the layout) already carries the watch list.
  useEffect(() => {
    setWatched((user?.watched_auction_ids || []).includes(id));
  }, [user, id]);

  const status = effectiveStatus(auction, Date.now());
  const subscribed = auction && isSubscribed(auction, user?.id);
  const sealed = isClosestMode(auction);
  const nextBid = auction ? (auction.current_price || auction.start_price) + auction.bid_increment : 0;
  // The field follows the minimum until the member types or picks an amount;
  // a typed amount is never silently raised (it is rejected as too low instead).
  const bidTyped = useRef(false);
  const editBidAmount = (v) => { bidTyped.current = true; setBidAmount(v); };
  // Closest to Price starts empty: only highest-bid mode pre-fills the next minimum,
  // and only once the auction (and so its mode) is known.
  useEffect(() => {
    if (!auction) return;
    if (sealed) return;
    if (!bidTyped.current) setBidAmount(nextBid);
  }, [nextBid, sealed, !!auction]); // eslint-disable-line react-hooks/exhaustive-deps
  const filled = auction?.subscriber_ids?.length || 0;
  const seatsLeft = auction ? Math.max(0, closeQuota(auction) - filled) : 0;
  const totalMs = auction ? auction.duration_minutes * 60000 : 0;
  const { on: maintenance } = useMaintenance();
  const showQuickBid = subscribed && status === "live" && !sealed && !maintenance;
  // Not yet approved: the server would refuse the join, so show why instead
  // of the Join button (staff and "allow" overrides are exempt).
  const mustVerify = needsVerification(user, "join_auctions");

  // outbid detection
  useEffect(() => {
    if (!auction || !user) return;
    const cur = auction.highest_bidder_id;
    if (prevHighest.current === user.id && cur && cur !== user.id) setOutbid(true);
    prevHighest.current = cur || prevHighest.current;
  }, [auction, user]); // eslint-disable-line react-hooks/exhaustive-deps

  // auto-bid up to the user's ceiling
  useEffect(() => {
    if (sealed || maintenance) return;
    if (!subscribed || status !== "live" || !maxBid || !user || hittingBid.current) return;
    if (auction.highest_bidder_id === user.id) return;
    if (nextBid > maxBid) return;
    if (autoGuard.current === nextBid) return;
    autoGuard.current = nextBid;
    (async () => { await placeBid(nextBid, true); })();
  }, [auction, maxBid, nextBid, status, subscribed, user, sealed, maintenance]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleJoin = async () => {
    if (!user) return;
    if (balance < auction.entry_fee) {
      toast.error(t.auction.insufficientBalance, {
        action: { label: t.auction.depositNow, onClick: () => { window.location.href = "/wallet"; } },
      });
      return;
    }
    // A free entry needs no money confirmation.
    if (Number(auction.entry_fee) > 0) { setJoinConfirm(true); return; }
    await doJoin();
  };


  const doJoin = async () => {
    setJoinConfirm(false);
    try {
      // Wallet, room and "my auctions" caches refresh in the mutation's onSuccess.
      const res = await actions.join.mutateAsync();
      if (res.data?.error) { if (res.data.error === "maintenance_mode") markMaintenance(qc); toast.error(errorKey(res.data.error)); return; }
      toast.success(t.auction.subscribed);
    } catch (e) {
      toast.error(errorKey(e?.message));
    }
  };

  const navigateToWallet = () => { window.location.href = "/deposit"; };

  // A taken/burned number is a dead end, so offer the nearest free one instead
  // of a bare error. The server only reveals that single suggestion.
  const suggestFreeNumber = async (amt, code) => {
    try {
      const res = await base44.functions.invoke("auctionFreeNumber", { auction_id: auction.id, near: amt });
      const n = res?.data?.suggestion;
      if (n == null) { toast.error(errorKey(code)); return; }
      const pretty = formatMoney(Number(n));
      toast.error(
        (t.auction.burnedSuggest || "That number is burned. The closest free number is {number}.")
          .replace("{number}", pretty),
        {
          action: {
            label: (t.auction.suggestFree || "Try {number} instead").replace("{number}", pretty),
            onClick: () => setBidAmount(String(Number(n).toFixed(2))),
          },
        }
      );
    } catch {
      toast.error(errorKey(code));
    }
  };


  const placeBid = async (amount, isAuto) => {
    if (!subscribed) return false;
    // A submit already in flight is never duplicated by another tap.
    if (hittingBid.current && actionLoading) return false;
    // D-11: the leader waits until someone outbids them (the server refuses too).
    if (!sealed && auction?.highest_bidder_id && auction.highest_bidder_id === user?.id) {
      if (!isAuto) toast.info(t.auction.alreadyTop);
      return false;
    }
    const amt = Number(amount ?? bidAmount);
    if (sealed) {
      const bad = validClosestAmount(auction, amt, bidState);
      // A cancelled number gets the same "closest free number" offer as a server refusal.
      if (bad === "errNumberBurned") { if (!isAuto) suggestFreeNumber(amt, "number_burned"); return false; }
      if (bad) { toast.error(String(t.auction[bad] || bad).replace("{max}", formatMoney(maxOpenNumber(auction)))); return false; }
    } else if (!amt || amt < nextBid) {
      if (!isAuto) toast.error(t.auction.tooLowMin.replace("{min}", formatMoney(Number(nextBid))));
      return false;
    }
    // A bid is a promise, not a payment: the wallet is never required to cover
    // the bid amount. Money is only needed for a per-bid fee or for extra bids
    // beyond the free quota, and the server checks that.


    hittingBid.current = true;
    try {
      // Retry dedupe: one stable key per attempt (amount + auction). A double
      // tap or a retried request reuses the key, so the server records one bid.
      const key = pendingBidKey.current || `${auction.id}:${amt}:${crypto.randomUUID()}`;
      pendingBidKey.current = key;
      const res = await actions.placeBid.mutateAsync({ amount: amt, client_request_id: key });
      // The server answered: this attempt is finished, so the next bid gets a
      // fresh key (only a thrown network error keeps the key for a safe retry).
      pendingBidKey.current = null;
      if (res.data?.error) {
        const code = String(res.data.error);
        if (code === "maintenance_mode") {
          markMaintenance(qc);
          // An automatic bid may try this price again once maintenance is over.
          if (isAuto) autoGuard.current = null;
        }
        if (code.startsWith("rate_limited")) {
          const [, lim, win, secs] = code.split(":");
          const wait = Math.max(1, Number(secs || 0));
          // Keep the widget honest about the fresh server state.
          loadBidState();
          if (!isAuto) {
            const unlockAt = new Date(Date.now() + wait * 1000);
            toast.error(
              (t.auction.errRateLimitedExact ||
                "You used all {limit} bids for this {window}-minute window. Your next bid unlocks in {sec} (at {clock}).")
                .replace("{limit}", String(lim || 0))
                .replace("{window}", String(win || 0))
                .replace("{sec}", formatCountdown(wait * 1000))
                .replace("{clock}", unlockAt.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" }))
            );
          }
          return false;
        }
        if (code.startsWith("insufficient_funds_for_fee")) {
          refreshWallet();
          if (!isAuto) {
            const [, haveRaw, feeRaw] = code.split(":");
            const fee = Number(feeRaw || auction?.extra_bid_price || auction?.bid_fee || 0);
            const have = Number(haveRaw ?? balance ?? 0);
            const needed = Math.max(0, fee - have);
            toast.error(
              (t.auction.insufficientFeeFunds ||
                "Each number in this auction costs {fee}. Your balance is {balance} — deposit {needed} more to keep bidding.")
                .replace("{fee}", formatMoney(fee))
                .replace("{balance}", formatMoney(have))
                .replace("{needed}", formatMoney(needed)),
              { action: { label: t.auction.depositNow, onClick: () => { window.location.hash = ""; navigateToWallet(); } } }
            );
          }
          return false;
        }
        if (code.startsWith("quota_reached")) {
          const [, quota] = code.split(":");
          loadBidState();
          if (!isAuto) {
            toast.error(
              (t.auction.errQuotaReached || "You have used all {quota} of your numbers for this round.")
                .replace("{quota}", String(quota || auction?.bids_per_participant || 0))
            );
          }
          return false;
        }
        // Fair participation limits: per auction, per day, per request, cooldown.
        if (code.startsWith("participation_limit_reached")) {
          loadBidState();
          if (!isAuto) toast.error(t.auction.errParticipationLimit || "You have reached your maximum participation limit for this auction. You may still participate in other auctions, provided you have not reached your daily participation limit.");
          return false;
        }
        if (code.startsWith("daily_limit_reached")) {
          loadBidState();
          if (!isAuto) toast.error(t.auction.errDailyLimit || "You have reached your daily participation limit. You can participate again tomorrow.");
          return false;
        }
        if (code.startsWith("cooldown")) {
          const [, secs] = code.split(":");
          loadBidState();
          if (!isAuto) {
            toast.error((t.auction.errCooldown || "Please wait {sec} before your next submission.")
              .replace("{sec}", formatCountdown(Math.max(1, Number(secs || 1)) * 1000)));
          }
          return false;
        }
        if (code.startsWith("too_many_per_request")) {
          const [, max] = code.split(":");
          if (!isAuto) toast.error((t.auction.errTooManyPerRequest || "You can submit at most {max} number(s) at a time.").replace("{max}", String(max || 1)));
          return false;
        }
        // Your own number again: not cancelled, just already yours.
        if (code.startsWith("duplicate_own")) {
          if (!isAuto) toast.error(t.auction.errDuplicateOwn || "You already submitted that number.");
          return false;
        }
        if (code.startsWith("number_burned")) {
          loadBidState();
          if (!isAuto) suggestFreeNumber(amt, code);
          return false;
        }

        if (!isAuto) toast.error(errorKey(code));
        return false;

      }
      setOutbid(false);
      // Accepted: the field goes back to tracking the new minimum.
      bidTyped.current = false;
      if (!sealed) setBidAmount(Number((amt + Number(auction.bid_increment || 0)).toFixed(2)));
      if (sealed) {
        refreshWallet();
        setBidAmount("");
        const paid = Number(res.data?.fee || 0);
        const feeNote = paid > 0
          ? ` · ${(t.auction.onCharged || "{price} charged").replace("{price}", formatMoney(paid))}`
          : "";
        if (res.data?.burned) toast.error(`${t.auction.sealedBurnedNow}${feeNote}`);
        else toast.success(`${t.auction.sealedSubmitted}: ${formatMoney(amt)}${feeNote}`);
        return !res.data?.burned;
      }
      if (res.data?.extended && !isAuto) {
        toast.info(t.auction.antiSnipeExtended || "Last-second bid: the auction clock was extended.");
      }
      if (!isAuto) toast.success(`${formatMoney(amt)} ✓`);
      return true;
    } catch (e) {
      toast.error(errorKey(e?.message));
      return false;
    } finally {
      hittingBid.current = false;
    }
  };

  const errorKey = (code) => ({
    insufficient_balance: t.auction.insufficientBalance,
    seats_full: t.auction.seatsFull,
    already_joined: t.auction.alreadyJoined,
    not_live: t.auction.notLive,
    not_subscribed: t.auction.notSubscribed,
    verification_pending: t.auction.needVerification,
    tooLow: t.auction.tooLowMin.replace("{min}", formatMoney(Number(nextBid))),
    already_top: t.auction.alreadyTop,
    number_burned: t.auction.errNumberBurned,
    
    quota_reached: (t.auction.errQuotaReached || "You have used all your numbers for this round.").replace("{quota}", String(auction?.bids_per_participant ?? 5)),
    email_not_verified: t.auction.errEmailNotVerified || "Confirm your email address before joining or submitting numbers.",
    maintenance_mode: t.auction.errMaintenance,
    extra_bids_disabled: t.auction.errExtraBidsDisabled,
    duplicate_own: t.auction.errDuplicateOwn,
    out_of_range: (t.auction.errOutOfRange || "")
      .replace("{max}", formatMoney(maxOpenNumber(auction))),
    bad_step: t.auction.errBadStep,
    insufficient_funds_for_fee: t.auction.insufficientBidFunds,
    "Auction ended": t.auction.ended,
    account_suspended: t.auction.errAccountSuspended,
    auction_not_joinable: t.auction.errNotJoinable,
    not_found: t.auction.errAuctionNotFound,
    permission_denied: t.auction.errPermission,
    staff_cannot_participate: t.auction.errStaff,
    session_expired: t.auction.errSessionExpired,
    no_target_price: t.auction.errNoTargetPrice,
    insufficient_funds_for_bid: t.auction.insufficientBidFunds,
    participation_limit_reached: t.auction.errParticipationLimit || "You have reached your maximum participation limit for this auction. You may still participate in other auctions, provided you have not reached your daily participation limit.",
    daily_limit_reached: t.auction.errDailyLimit || "You have reached your daily participation limit. You can participate again tomorrow.",
  })[String(code || "").replace(/^(participation_limit_reached|daily_limit_reached):.*$/, "$1")] || friendlyFallback(code);

  // Never show a raw server code or database message to a player: known
  // codes are mapped above, anything else gets a plain generic message.
  const friendlyFallback = (code) => {
    const s = String(code || "");
    const technical = !s || /^[a-z0-9]+(_[a-z0-9]+)+(:.*)?$/.test(s) || /^(Missing|Invalid|bid_failed|join_failed)\b/.test(s)
      || /violat|constraint|relation|column|function|syntax|null value|duplicate key|PGRST|JWT|fetch/i.test(s);
    return technical ? (t.auction.errGeneric || "Something went wrong. Please try again in a moment.") : s;
  };


  const toggleWatch = async () => {
    try {
      const u = await base44.auth.me();
      const cur = u?.watched_auction_ids || [];
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
      const updated = await base44.auth.updateMe({ watched_auction_ids: next });
      qc.setQueryData(accountKeys.me(), updated);
      setWatched(next.includes(id));
    } catch (e) {
      toast.error(errorKey(e?.message));
    }
  };

  const share = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast.success(t.auction.shareCopied);
    } catch {
      toast.error("Error");
    }
  };

  if (!auction) {
    if (!isPending && error) throw error; // route errorComponent / notFound handles it
    return null; // the route loader waits for the auction; only if the cache was dropped
  }
  if (bidsPending) {
    return null; // never show "no bids yet" before the bids are in
  }

  const badge = statusBadgeOf(t, status, auction);
  const statusBadge = cn(STATUS_TONE_CLS[badge.tone], badge.tone === "live" && "animate-pulse");
  const statusLabel = badge.label;
  // A voided round (cancelled / no winner) is closed like an ended one.
  const closed = status === "ended" || !!voidKind(auction);

  const joinDialog = (
    <JoinConfirmDialog
      open={joinConfirm}
      onOpenChange={setJoinConfirm}
      fee={auction.entry_fee}
      balance={balance}
      symbol={symbol}
      title={auction.title}
      openNumbers={auction.mode === "closest"}
      onConfirm={doJoin}
    />
  );

  if (isMobile) {
    return (
      <>
      {joinDialog}
      <MobileAuctionDetail
        auction={auction}
        bids={bids}
        user={user}
        status={status}
        totalMs={totalMs}
        nextBid={nextBid}
        bidAmount={bidAmount}
        setBidAmount={editBidAmount}
        maxBid={maxBid}
        setMaxBid={setMaxBid}
        onBid={() => placeBid()}
        sealed={sealed}
        bidState={bidState}
        balance={balance}
        onJoin={handleJoin}
        mustVerify={mustVerify}
        maintenance={maintenance}
        actionLoading={actionLoading}
        subscribed={subscribed}
        watched={watched}
        onWatch={toggleWatch}
        onShare={share}
        outbid={outbid}
        filled={filled}
        seatsLeft={seatsLeft}
        symbol={symbol}
        backTo="/auctions"
        t={t}
        dir={dir}
        onRefresh={refreshAll}
      />
      </>
    );
  }


  return (
    <div className={cn("min-h-[calc(100vh-4rem)] space-y-6 pb-28 sm:pb-4", showQuickBid && "pb-52 sm:pb-4")} dir={dir}>
      <Link to="/auctions" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-accent">
        <ArrowLeft className={cn("w-4 h-4")} /> {t.auction.back}
      </Link>

      <div className="grid lg:grid-cols-2 gap-8">
        {/* Desktop: photo + leaderboard stay in view (below the 4rem header)
            while the bidding column scrolls. self-start stops the grid
            stretching it; if "show all bids" makes it taller than the screen,
            the column scrolls on its own. */}
        <div className="space-y-4 lg:sticky lg:top-24 lg:self-start lg:max-h-[calc(100vh-7rem)] lg:overflow-y-auto lg:overscroll-contain">
          <AuctionGallery auction={auction} />
          <Leaderboard
            bids={bids}
            currentUserId={user?.id}
            live={status === "live"}
            closest={sealed}
            target={Number(auction.target_price || 0)}
            names={bidState.names}
            allBids={bidState.all}
          />
        </div>
        <div className="space-y-6">
          <div>
            <div className="flex items-start justify-between gap-3 mb-3">
              <span className={cn("inline-block text-xs font-bold px-3 py-1 rounded-md border", statusBadge)}>{statusLabel}</span>
              <WatchShareBar watched={watched} onWatch={toggleWatch} onShare={share} />
            </div>
            <h1 className="font-display text-3xl font-extrabold tracking-tight text-foreground">{auction.title}</h1>
            <p className="text-muted-foreground mt-2 leading-relaxed">{auction.description}</p>
          </div>

          <div className="rounded-xl border border-primary/30 bg-card p-5 space-y-4 shadow-[0_16px_40px_-28px_hsl(var(--primary)/0.5)]">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-xs text-muted-foreground">{sealed ? t.auction.sealedTarget : t.auction.currentPrice}</p>
                <p className="font-display text-4xl font-extrabold text-primary drop-shadow-[0_0_14px_hsl(var(--primary)/0.25)]">
                  <Money amount={sealed ? auction.target_price : auction.current_price} codeClassName="text-primary/60" />
                </p>
                {sealed && Number(auction.market_price) > 0 && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t.auction.marketPrice} <s className="tabular-nums">{formatMoney(Number(auction.market_price))}</s>
                  </p>
                )}
              </div>
              <LiveCountdownRing auction={auction} total={totalMs} status={status} />
            </div>
            <div className="grid grid-cols-3 gap-3 pt-3 border-t border-border">
              <Stat icon={Users} label={t.auction.seats} value={`${filled}/${auction.max_subscribers}`} color="text-accent" />
              <Stat icon={Clock} label={t.auction.duration} value={formatDuration(auction.duration_minutes, t)} color="text-primary" />
              {sealed
                ? Number(auction.market_price) > 0
                  ? <Stat icon={TrendingUp} label={t.auction.marketPrice} value={formatMoney(Number(auction.market_price))} color="text-success" />
                  : <Stat icon={TrendingUp} label={t.auction.sealedTarget} value={formatMoney(Number(auction.target_price || 0))} color="text-success" />
                : <Stat icon={TrendingUp} label={t.auction.bidIncrement} value={formatMoney(auction.bid_increment)} color="text-success" />}
            </div>
            {subscribed && <MyBidsCard auction={auction} bidState={bidState} />}
          </div>


          {outbid && status === "live" && !sealed && (
            <div className="rounded-xl bg-destructive/10 border border-destructive/30 p-3 flex items-center gap-2 text-sm text-destructive font-bold">
              <AlertTriangle className="w-4 h-4" /> {t.auction.outbidAlert}
            </div>
          )}


          <VoidedNotice auction={auction} />

          {!closed && maintenance && <MaintenanceNotice />}
          {!closed && !subscribed && mustVerify && <VerificationNotice user={user} />}

          {!closed && !subscribed && !mustVerify && !maintenance && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">{t.auction.entryFee}</span>
                <span className="font-bold text-foreground">{formatMoney(auction.entry_fee)}</span>
              </div>
              <Button onClick={handleJoin} disabled={actionLoading} className="gold-button w-full h-12 text-base font-bold">
                {actionLoading ? t.auction.joining : t.auction.join.replace("{fee}", formatMoney(auction.entry_fee))}
              </Button>
              <p className="text-xs text-muted-foreground text-center">
                {seatsLeft > 0
                  ? <>{status === "open" && <>{startHint(auction, { firstJoin: t.auction.startsOnFirstJoin, startsAt: t.auction.startsAt })} · </>}{t.auction.seatsLeft.replace("{count}", seatsLeft)}</>
                  : t.auction.seatsTargetMet}
              </p>
            </div>
          )}

          <ParticipantQuota auction={auction} status={status} />

          <AuctionTimeline auction={auction} status={status} />

          {subscribed && status === "open" && (
            <div className="rounded-xl border border-border bg-card p-5 text-center text-sm text-muted-foreground">
              {startHint(auction, { firstJoin: t.auction.startsOnFirstJoin, startsAt: t.auction.startsAt })}
            </div>
          )}

          {subscribed && status === "live" && !maintenance && (
            <div className="rounded-xl border border-border bg-card p-5 space-y-4">
              <BidPaceMeter rate={bidState?.rate} onExpire={loadBidState} />
              {sealed ? (
                <SealedBidPanel
                  auction={auction}
                  bidState={bidState}
                  bidAmount={bidAmount}
                  setBidAmount={editBidAmount}
                  onBid={() => placeBid()}
                  actionLoading={actionLoading}
                  symbol={symbol}
                  balance={balance}
                />
              ) : (
              <BidPanel
                subscribed={subscribed}
                status={status}
                nextBid={nextBid}
                bidIncrement={auction.bid_increment}
                bidAmount={bidAmount}
                setBidAmount={editBidAmount}
                onBid={() => placeBid()}
                actionLoading={actionLoading}
                maxBid={maxBid}
                setMaxBid={setMaxBid}
              />
              )}
            </div>
          )}


          <WinnerAnnouncement auction={auction} status={status} youWon={auction.winner_id === user?.id} />

          <WinnerCelebration status={status} auction={auction} userId={user?.id} />


          {status === "ended" && auction.winner_id === user?.id && (
            <WinnerClaim auction={auction} user={user} />
          )}

          {status === "ended" && (
            <Button asChild variant="outline" className="h-11 w-full gap-2 rounded-xl font-bold">
              <Link to="/auction/$id/results" params={{ id: auction.id }}>
                <Trophy className="h-4 w-4" /> {t.auction.results}
              </Link>
            </Button>
          )}
        </div>
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        {!sealed && <ActivityFeed bids={bids} currentUserId={user?.id} names={bidState.names} />}
        <div className={cn(sealed && "lg:col-span-2")}>
          <AuctionChat
            auctionId={id}
            user={user}
            joined={!!subscribed}
            closed={status === "ended" || ["voided", "voiding"].includes(auction.status)}
          />
        </div>
      </div>

      {showQuickBid && (
        <div className="sm:hidden fixed dock-above-tabbar inset-x-0 z-30 border-t border-border bg-card/95 backdrop-blur-xl px-4 py-3 px-safe shadow-[0_-4px_20px_rgba(17,24,39,0.06)]">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{t.auction.currentPrice}</p>
              <Money amount={auction.current_price} className="font-display text-xl font-extrabold text-primary truncate" codeClassName="text-primary/60" />
            </div>
            <Button onClick={() => placeBid(nextBid)} disabled={actionLoading} className="gold-button h-11 px-6 font-bold gap-2 shrink-0">
              {actionLoading ? t.auction.bidding : <span className="flex items-center gap-2"><Zap className="w-4 h-4" />{t.auction.bidMinimum} · <Money amount={nextBid} /></span>}
            </Button>
          </div>
        </div>
      )}
      {joinDialog}
    </div>
  );
}


/** The only part of the page that re-renders every second. */
function LiveCountdownRing({ auction, total, status }) {
  const now = useNow(status === "live");
  return <CountdownRing remaining={status === "live" ? timeRemaining(auction, now) : 0} total={total} status={status} />;
}

function Stat({ icon: Icon, label, value, color }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><Icon className={cn("w-3.5 h-3.5", color)} />{label}</div>
      <p className="text-sm font-bold text-foreground">{value}</p>
    </div>
  );
}

function useMediaQueryLess640() {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches
  );
  useEffect(() => {
    const mql = window.matchMedia("(max-width: 639px)");
    const onChange = () => setIsMobile(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return isMobile;
}