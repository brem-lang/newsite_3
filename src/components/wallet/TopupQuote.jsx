import React from "react";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatIn, formatRate, quoteTopup } from "@/lib/topup";

import { formatMoney } from "@/lib/currency";
/**
 * Preview shown before a top-up is submitted: what the member pays (in the
 * method's currency), the flat fee, the rate, and the dollars their wallet
 * receives. `rate` is a normalised topup_rates row (see useTopupRates).
 */
export default function TopupQuote({ amount, rate, className, compact = false }) {
  const { t } = useI18n();
  const tu = t.topup;
  if (!rate?.rate || !rate.enabled) {
    return <p className={cn("text-xs text-warning", className)}>{tu.rateNotSet}</p>;
  }
  const q = quoteTopup(amount, rate.rate, rate.fee);
  const rows = [
    [tu.youPay, formatIn(q.paid, rate.currency)],
    ...(q.fee > 0 ? [[tu.fee, `− ${formatIn(q.fee, rate.currency)}`]] : []),
    [tu.rate, formatRate(q.rate, rate.currency)],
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
        <span className="tabular-nums font-extrabold text-success">{formatMoney(q.usd)}</span>
      </div>
      {!compact && <p className="text-[11px] leading-snug text-muted-foreground">{tu.rateNote}</p>}
    </div>
  );
}
