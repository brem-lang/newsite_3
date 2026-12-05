import React from "react";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatPhp, formatRate, quoteTopup } from "@/lib/topup";

/**
 * PHP → USD preview shown before a top-up is submitted: what the member pays,
 * the flat fee, the rate, and the dollars their wallet receives.
 */
export default function TopupQuote({ php, cfg, className, compact = false }) {
  const { t } = useI18n();
  const tu = t.topup;
  if (!cfg?.rate) {
    return <p className={cn("text-xs text-warning", className)}>{tu.rateNotSet}</p>;
  }
  const q = quoteTopup(php, cfg.rate, cfg.fee);
  const rows = [
    [tu.youPay, formatPhp(q.php)],
    ...(q.fee > 0 ? [[tu.fee, `− ${formatPhp(q.fee)}`]] : []),
    [tu.rate, formatRate(q.rate)],
  ];
  return (
    <div className={cn("rounded-xl border border-border bg-secondary/40 text-sm", compact ? "p-2.5 space-y-1" : "p-3.5 space-y-1.5", className)}>
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-3">
          <span className="text-muted-foreground text-xs">{label}</span>
          <span className="tabular-nums font-medium text-xs">{value}</span>
        </div>
      ))}
      <div className="flex items-center justify-between gap-3 border-t border-border pt-1.5">
        <span className="font-semibold">{tu.youGet}</span>
        <span className="tabular-nums font-extrabold text-success">${q.usd.toFixed(2)}</span>
      </div>
      {!compact && <p className="text-[11px] leading-snug text-muted-foreground">{tu.rateNote}</p>}
    </div>
  );
}
