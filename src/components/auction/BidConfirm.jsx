import React from "react";
import { CheckCircle2, Wallet, Zap, Gavel } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Money, formatMoney } from "@/lib/currency";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { openNumbersQuota } from "@/lib/auction";

/**
 * Screen 06 — bid review and confirmation.
 * The amount the participant typed is shown one more time with what this
 * submit costs, the wallet balance and the bids left, before it is saved.
 * Closest to Price: the cost is the extra-number price once the free numbers are
 * used up (same rule as the server), never the per-bid fee, which is $0 there.
 */
export default function BidConfirm({
  auction, amount, balance, bidState, loading, placed, onConfirm, onCancel, onClose,
}) {
  const { lang } = useI18n();
  const copy = {
        review: "Confirm your bid",
        yourBid: "Your bid",
        fee: "Bid fee",
        free: "Free",
        freeNumber: "Free number",
        extraNumber: "Extra number",
        numbersLeft: "Numbers left",
        confirmPaid: "Confirm · ",
        balance: "Wallet balance",
        left: "Bids left",
        confirm: "Confirm bid",
        cancel: "Back",
        saving: "Saving...",
        done: "Your bid is saved",
        doneHint: "It now appears on the auction straight away.",
        close: "Close",
        winPays: "If you win, you pay the selling price of {price}, not your number.",
        burnFee: "If someone else picks this number too, it is cancelled for both of you and its fee is not returned when the round has a winner.",
      };

  const openNumbers = auction?.mode === "closest";
  const used = Array.isArray(bidState?.mine) ? bidState.mine.length : 0;
  let fee;
  let left;
  if (openNumbers) {
    const q = openNumbersQuota(auction, bidState);
    fee = q.nextFee;
    left = Math.max(0, q.cap - used);
  } else {
    fee = Number(auction?.bid_fee || 0);
    const baseQuota = Math.max(0, Number(auction?.bids_per_participant ?? 0));
    const quota = baseQuota ? baseQuota + Math.max(0, Number(bidState?.credits || 0)) : 0;
    left = quota ? Math.max(0, quota - used) : null;
  }

  if (placed) {
    return (
      <div className="space-y-4 py-2 text-center">
        <span className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-success/15 text-success">
          <CheckCircle2 className="h-9 w-9" />
        </span>
        <div>
          <p className="font-display text-lg font-extrabold text-foreground">{copy.done}</p>
          <p className="mt-1 text-[12px] text-muted-foreground">{copy.doneHint}</p>
        </div>
        <Money amount={amount} className="block font-display text-3xl font-extrabold text-primary" />
        <Button onClick={onClose} className="gold-button h-12 w-full rounded-xl font-bold">{copy.close}</Button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="rounded-2xl border border-primary/40 bg-primary/10 p-4 text-center shadow-[0_0_28px_-12px_hsl(var(--primary)/0.6)]">
        <p className="text-[10px] font-bold uppercase tracking-widest text-primary">{copy.yourBid}</p>
        <Money amount={amount} className="mt-1 block font-display text-[34px] font-extrabold leading-none text-primary" />
        <p className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-bold text-muted-foreground">
          <Gavel className="h-3.5 w-3.5" />
          {openNumbers
            ? fee > 0 ? <>{copy.extraNumber}: <Money amount={fee} /></> : copy.freeNumber
            : <>{copy.fee}: {fee > 0 ? <Money amount={fee} /> : copy.free}</>}
        </p>
      </div>

      {openNumbers && (
        <div className="space-y-1 rounded-xl border border-border bg-secondary/40 p-3 text-[12px] text-muted-foreground">
          <p>{copy.winPays.replace("{price}", formatMoney(Number(auction?.target_price || 0)))}</p>
          {fee > 0 && <p>{copy.burnFee}</p>}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-xl border border-accent/30 bg-accent/10 p-3">
          <p className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase text-accent">
            <Wallet className="h-3.5 w-3.5" /> {copy.balance}
          </p>
          <Money amount={Number(balance || 0)} className="mt-1 block font-display text-base font-extrabold text-foreground" />
        </div>
        <div className="rounded-xl border border-accent/30 bg-accent/10 p-3">
          <p className="text-[10px] font-bold uppercase text-accent">{openNumbers ? copy.numbersLeft : copy.left}</p>
          <p className={cn("mt-1 font-display text-base font-extrabold tabular-nums text-foreground")}>
            {left === null ? "∞" : left}
          </p>
        </div>
      </div>

      <Button
        onClick={onConfirm}
        disabled={loading}
        className="gold-button h-13 min-h-[52px] w-full gap-2 rounded-2xl text-[15px] font-bold active:scale-[0.98]"
      >
        {loading ? copy.saving : <span className="flex items-center gap-2"><Zap className="h-4 w-4" />{fee > 0 ? <>{copy.confirmPaid}<Money amount={fee} /></> : copy.confirm}</span>}
      </Button>
      <Button variant="outline" onClick={onCancel} disabled={loading} className="h-11 w-full rounded-xl font-bold">
        {copy.cancel}
      </Button>
    </div>
  );
}
