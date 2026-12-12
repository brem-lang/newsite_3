import React from "react";
import { Lock, Flame, Send, CheckCircle2, Coins } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { sealedStep, snapToStep, maxOpenNumber, openNumbersQuota } from "@/lib/auction";

import { formatNumber } from "@/lib/currency";
/**
 * Closest to Price console: the player submits unique numbers from $0.01 up to one
 * cent below the selling price. The highest unique number wins; a number picked
 * by two players is cancelled for both. Free numbers cost nothing; once they
 * are used, each extra number is charged when it is submitted, up to the
 * auction's extra limit.
 */
export default function SealedBidPanel({
  auction,
  bidState,
  bidAmount,
  setBidAmount,
  onBid,
  actionLoading,
  symbol = "$",
  compact = false,
  balance = null,
}) {
  const { t } = useI18n();
  const A = t.auction;
  const target = Number(auction?.target_price || 0);
  const maxNumber = maxOpenNumber(auction);
  const step = sealedStep(auction);
  const burned = bidState?.burned || [];
  const mine = bidState?.mine || [];
  const fmt = (n) => formatNumber(n);
  const nf = (n) => Number(n).toLocaleString("en-GB");
  const q = openNumbersQuota(auction, bidState);
  // Fair participation limits from the server. Free and paid numbers, and
  // cancelled ones, all count; wallet top-ups never raise them.
  const p = bidState?.participation || null;
  const dailyReached = !!p?.daily_reached;
  const auctionReached = !!p?.auction_reached;
  const limitMessage = dailyReached
    ? (A.errDailyLimit || "You have reached your daily participation limit. You can participate again tomorrow.")
    : auctionReached
      ? (A.errParticipationLimit || "You have reached your maximum participation limit for this auction. You may still participate in other auctions, provided you have not reached your daily participation limit.")
      : null;
  const blocked = q.reached || !!limitMessage;
  const lowBalance = !blocked && q.nextFee > 0 && balance !== null && Number(balance) < q.nextFee;

  // What will actually be submitted once the typed value is rounded to cents.
  const typed = String(bidAmount ?? "").trim();
  const snapped = typed ? snapToStep(auction, typed) : "";
  const showRounded = !!snapped && Number(snapped) !== Number(typed);

  const totalNumbers = Number(bidState?.total_numbers || 0);
  const freeNumbers = Number(bidState?.free_numbers || 0);

  const badge = limitMessage
    ? { text: A.onLimitBadge || "Participation limit reached", cls: "bg-muted text-muted-foreground" }
    : q.reached
    ? { text: A.onAllUsed || "All your numbers are used", cls: "bg-muted text-muted-foreground" }
    : q.freeLeft > 0
      ? { text: (A.onFreeLeftBadge || "{n} free numbers left").replace("{n}", nf(q.freeLeft)), cls: "bg-success/10 text-success" }
      : { text: (A.onNextCostsBadge || "Next number: {price}").replace("{price}", `${symbol}${fmt(q.nextFee)}`), cls: "bg-primary/10 text-primary" };

  return (
    <div className="space-y-4">
      {/* Header: title + what the next number costs */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">
          <Lock className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">{A.sealedTitle}</span>
        </span>
        <span className={cn("inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-bold", badge.cls)}>
          <CheckCircle2 className="w-3 h-3 shrink-0" />
          {badge.text}
        </span>
      </div>

      {/* Stat strip: numbers used / free left / extra left */}
      <div className="native-panel grid grid-cols-3 divide-x divide-border rounded-xl overflow-hidden">
        <div className="flex flex-col items-center justify-center py-3 px-1 text-center">
          <p className={cn("text-lg font-extrabold tabular-nums leading-none", q.reached ? "text-muted-foreground" : "text-accent")}>
            {q.used}<span className="text-xs font-bold text-muted-foreground">/{q.cap}</span>
          </p>
          <p className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground leading-tight">
            {A.sealedPicksShort || "Your numbers"}
          </p>
        </div>
        <div className="flex flex-col items-center justify-center py-3 px-1 text-center">
          <p className={cn("text-lg font-extrabold tabular-nums leading-none", q.freeLeft === 0 ? "text-muted-foreground" : "text-success")}>
            {q.freeLeft}<span className="text-xs font-bold text-muted-foreground">/{q.freeQuota}</span>
          </p>
          <p className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground leading-tight">
            {A.onFreeShort || "Free left"}
          </p>
        </div>
        <div className="flex flex-col items-center justify-center py-3 px-1 text-center">
          <p className={cn("text-lg font-extrabold tabular-nums leading-none", q.extraLeft === 0 ? "text-muted-foreground" : "text-foreground")}>
            {q.extraMax > 0 ? <>{q.extraLeft}<span className="text-xs font-bold text-muted-foreground">/{q.extraMax}</span></> : "—"}
          </p>
          <p className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground leading-tight">
            {q.extraMax > 0
              ? (A.onExtraShort || "Extra at {price}").replace("{price}", `${symbol}${fmt(q.extraPrice)}`)
              : (A.onNoExtras || "No extras")}
          </p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <Input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={bidAmount}
          disabled={blocked}
          // Plain digits and one decimal point only: no "1e2", no "-5", no
          // "1,234" silently turning into another number.
          onChange={(e) => {
            const raw = e.target.value.replace(/[^\d.]/g, "");
            const dot = raw.indexOf(".");
            setBidAmount(dot === -1 ? raw : raw.slice(0, dot + 1) + raw.slice(dot + 1).replace(/\./g, ""));
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !actionLoading && !blocked) {
              e.preventDefault();
              // A value that needs rounding is rounded first and shown, so the
              // player sees what a second Enter will submit.
              const s = snapToStep(auction, e.currentTarget.value);
              if (s && s !== e.currentTarget.value && Number(s) !== Number(e.currentTarget.value)) { setBidAmount(s); return; }
              onBid?.();
            }
          }}
          onBlur={(e) => {
            const s = snapToStep(auction, e.target.value);
            if (s && s !== e.target.value) setBidAmount(s);
          }}
          placeholder={A.sealedYourNumber}
          className="h-12 text-lg font-bold"
        />
        <Button
          onClick={onBid}
          disabled={actionLoading || blocked}
          className="cyan-button h-12 w-full sm:w-auto px-6 font-bold gap-2"
        >
          {actionLoading ? A.bidding : (
            <span className="flex items-center gap-2">
              <Send className="w-4 h-4" />
              {q.nextFee > 0
                ? (A.onSubmitPaid || "Submit · {price}").replace("{price}", `${symbol}${fmt(q.nextFee)}`)
                : (A.onSubmitFree || A.sealedSubmit)}
            </span>
          )}
        </Button>
      </div>
      {limitMessage && (
        <p role="status" className="-mt-2 rounded-md bg-warning/10 px-2 py-1.5 text-[11px] font-semibold text-warning">
          {limitMessage}
        </p>
      )}
      {!limitMessage && (Number(p?.auction_cap) > 0 || Number(p?.daily_limit) > 0) && (
        <p className="-mt-2 text-[11px] text-muted-foreground">
          {[
            Number(p.auction_cap) > 0 &&
              (A.onAuctionLimitLine || "This auction: {used} of {cap} submissions").replace("{used}", nf(p.auction_used)).replace("{cap}", nf(p.auction_cap)),
            Number(p.daily_limit) > 0 &&
              (A.onDailyLimitLine || "Today: {used} of {cap}").replace("{used}", nf(p.daily_used)).replace("{cap}", nf(p.daily_limit)),
          ].filter(Boolean).join(" · ")}
        </p>
      )}
      {showRounded && (
        <p className="-mt-2 text-[11px] font-semibold text-warning" dir="ltr">
          {(A.onRoundedTo || "Numbers use whole cents: this will be submitted as {n}.").replace("{n}", `${symbol}${fmt(snapped)}`)}
        </p>
      )}
      {lowBalance && (
        <p className="-mt-2 text-[11px] font-semibold text-destructive">
          {(A.onLowBalance || "Your balance ({balance}) does not cover the next extra number ({price}).")
            .replace("{balance}", `${symbol}${fmt(balance)}`)
            .replace("{price}", `${symbol}${fmt(q.nextFee)}`)}
        </p>
      )}
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {(A.sealedHint || "")
          .replace("{min}", `${symbol}${fmt(step)}`)
          .replace("{max}", `${symbol}${fmt(maxNumber)}`)
          .replace("{target}", `${symbol}${fmt(target)}`)}{" "}
        {(q.extraMax > 0 ? A.onFeesHint : A.onFeesHintNoExtra || A.onFeesHint || "")
          .replace("{free}", nf(q.freeQuota))
          .replace("{price}", `${symbol}${fmt(q.extraPrice)}`)
          .replace("{extra}", nf(q.extraMax))}{" "}
        {A.sealedFairHint || ""}
      </p>

      {totalNumbers > 0 && (
        <div className="native-panel rounded-xl p-3">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg bg-muted/60 py-1.5">
              <p className="text-sm font-bold tabular-nums text-foreground">{nf(totalNumbers)}</p>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{A.poolTotal || "Total"}</p>
            </div>
            <div className="rounded-lg bg-success/10 py-1.5">
              <p className="text-sm font-bold tabular-nums text-success">{nf(freeNumbers)}</p>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-success">{A.poolFreeShort || "Available"}</p>
            </div>
            <div className="rounded-lg bg-primary/10 py-1.5">
              <p className="text-sm font-bold tabular-nums text-primary">{nf(burned.length)}</p>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-primary">{A.poolBurnedShort || "Cancelled"}</p>
            </div>
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            {A.poolHint || "The round runs until its end time. Numbers already taken or cancelled cannot be picked again."}
          </p>
        </div>
      )}

      {q.extraMax > 0 && !q.reached && q.freeLeft === 0 && (
        <div className="rounded-xl border border-accent/35 bg-accent/10 p-3">
          <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
            <Coins className="w-3.5 h-3.5 text-accent" />
            {(A.onExtraTitle || "Extra numbers: {left} of {max} left").replace("{left}", nf(q.extraLeft)).replace("{max}", nf(q.extraMax))}
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            {(A.onExtraHint || "Each extra number costs {price}, charged from your wallet when you submit it.")
              .replace("{price}", `${symbol}${fmt(q.extraPrice)}`)}
          </p>
        </div>
      )}

      <div className={cn("grid gap-3", compact ? "grid-cols-1" : "sm:grid-cols-2")}>
        <div className="native-panel rounded-xl p-3">
          <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5 mb-2">
            <CheckCircle2 className="w-3.5 h-3.5 text-accent" /> {A.sealedMine}
          </p>
          {mine.length === 0 ? (
            <p className="text-xs text-muted-foreground">{A.sealedMineEmpty}</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {mine.map((m, i) => (
                <span
                  key={`${m.amount}-${i}`}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold",
                    m.burned ? "bg-muted text-muted-foreground line-through" : "bg-accent/10 text-accent"
                  )}
                  title={m.burned ? A.sealedBurnedTag : A.sealedActive}
                >
                  {symbol}{fmt(m.amount)}
                  <span className="text-[10px] font-semibold no-underline opacity-80">
                    {m.burned ? A.sealedBurnedTag : A.sealedActive}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="native-panel rounded-xl p-3">
          <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5 mb-2">
            <Flame className="w-3.5 h-3.5 text-primary" /> {A.sealedBurned}
            {burned.length > 0 && <span className="font-normal text-muted-foreground">({burned.length})</span>}
          </p>
          {burned.length === 0 ? (
            <p className="text-xs text-muted-foreground">{A.sealedBurnedEmpty}</p>
          ) : (
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
              {burned.map((n) => (
                <span key={n} className="inline-flex items-center rounded-full bg-primary/10 px-2.5 py-1 text-xs font-bold text-primary line-through">
                  {symbol}{fmt(n)}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
