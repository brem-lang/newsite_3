import React from "react";
import { Gavel } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { openNumbersQuota } from "@/lib/auction";

/**
 * Compact "how many bids do I have here" card.
 * Shows the bids the signed-in user placed in the current round and how many
 * are still left. Closest to Price uses the same limits as the server (free
 * numbers first, then pay-per-number extras up to the extra cap), so the
 * total is free + extra and never reads "15/10".
 */
export default function MyBidsCard({ auction, bidState, className }) {
  const { t } = useI18n();
  const A = t.auction;
  const mine = Array.isArray(bidState?.mine) ? bidState.mine : [];
  const used = mine.length;

  let quota = 0;
  let hint;
  if (auction?.mode === "closest") {
    const q = openNumbersQuota(auction, bidState);
    quota = q.cap;
    const left = Math.max(q.cap - used, 0);
    const freeMax = q.freeTotal; // free quota incl. pre-paid credits
    hint = q.extraMax > 0
      ? (A.myNumbersHint || "Free {free}/{freeMax} · Extra {extra}/{extraMax} · {left} left")
          .replace("{free}", String(Math.min(used, freeMax)))
          .replace("{freeMax}", String(freeMax))
          .replace("{extra}", String(q.extraUsed))
          .replace("{extraMax}", String(q.cap - freeMax))
          .replace("{left}", String(left))
      : (A.myNumbersHintFreeOnly || "{left} of {max} numbers left this round")
          .replace("{left}", String(left))
          .replace("{max}", String(q.cap));
  } else {
    const baseQuota = Math.max(0, Number(auction?.bids_per_participant ?? 0));
    const credits = Math.max(0, Number(bidState?.credits || 0));
    quota = baseQuota ? baseQuota + credits : 0;
    hint = quota
      ? A.myBidsHint.replace("{left}", String(Math.max(0, quota - used)))
      : A.myBidsHintNoQuota;
  }

  return (
    <div className={cn("rounded-xl border border-border bg-card p-3 shadow-sm", className)}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
            <Gavel className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase text-muted-foreground">{A.myBidsTitle}</p>
            <p className="text-[11px] text-muted-foreground truncate">{hint}</p>
          </div>
        </div>
        <p className="font-display text-xl font-extrabold tabular-nums leading-none text-foreground">
          {used}
          {quota ? <span className="text-xs font-bold text-muted-foreground">/{quota}</span> : null}
        </p>
      </div>
      {quota ? (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-primary transition-all"
            style={{ width: `${Math.min(100, Math.round((used / quota) * 100))}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}
