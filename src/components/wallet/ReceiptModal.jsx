import React from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogClose } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { useCurrency } from "@/lib/currency";
import { formatIn, formatRate, useTopupRates } from "@/lib/topup";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const TYPE_LABEL = (t) => ({
  topup: t.wallet.typeTopup,
  subscription: t.wallet.typeSubscription,
  winning_bid: t.wallet.typeWinning || t.auction.winner,
  refund: t.wallet.typeRefund,
  adjustment: "Adjustment"
});

export default function ReceiptModal({ transaction, open, onOpenChange }) {
  const { t } = useI18n();
  const { symbol } = useCurrency();
  useTopupRates(); // admin-set currency signs for the paid side
  if (!transaction) return null;

  const labels = TYPE_LABEL(t);
  const date = new Date(transaction.created_date).toLocaleString("en-GB");
  const amount = Math.abs(transaction.amount || 0);
  const sign = (transaction.amount || 0) >= 0 ? "+" : "-";
  const statusLabel = { pending: t.wallet.pending, confirmed: t.wallet.confirmed, failed: t.wallet.failed }[transaction.status] || transaction.status;

  // One list feeds both the dialog and the printout, so they always match.
  const paidCur = transaction.paid_currency;
  const isFx = !!paidCur && paidCur !== "USD";
  const rows = [
    { label: t.receipt.type, value: labels[transaction.type] || transaction.type },
    ...(isFx
      ? [
          { label: t.receipt.paid.replace("{currency}", paidCur), value: formatIn(transaction.paid_amount, paidCur) },
          ...(Number(transaction.fee_amount) > 0 ? [{ label: t.receipt.fee, value: `− ${formatIn(transaction.fee_amount, paidCur)}` }] : []),
          { label: t.receipt.rate, value: formatRate(transaction.fx_rate, paidCur) },
          { label: t.receipt.credited, value: `${sign}${symbol}${amount.toFixed(2)}`, strong: true },
        ]
      : [{ label: t.receipt.amount, value: `${sign}${symbol}${amount.toFixed(2)}`, strong: true }]),
    { label: t.receipt.status, value: statusLabel },
    transaction.reference_code && { label: t.receipt.refCode, value: transaction.reference_code },
    transaction.provider && { label: t.receipt.method, value: transaction.provider },
    transaction.reference && { label: t.receipt.reference, value: transaction.reference },
    { label: t.receipt.date, value: date },
    transaction.description && { label: t.receipt.desc, value: transaction.description },
  ].filter(Boolean);

  const print = () => {
    const w = window.open("", "_blank", "width=420,height=640");
    if (!w) return;
    const html = [
      "<!DOCTYPE html><html><head><meta charset='utf-8'><title>" + t.receipt.title + "</title>",
      "<style>body{font-family:system-ui,sans-serif;padding:32px;color:#111}h1{font-size:18px;margin:0}.sub{color:#666;font-size:12px}.row{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px dashed #ddd;font-size:14px}.label{color:#666}.amt{font-weight:bold}.brand{color:#16a34a;font-weight:800;margin-bottom:4px}</style></head><body>",
      "<div class='brand'>" + esc(t.receipt.title || "BidKita") + "</div>",
      "<h1>" + esc(t.receipt.desc) + "</h1><div class='sub'>" + esc(date) + "</div>",
      ...rows.map((r) => "<div class='row'><span class='label'>" + esc(r.label) + "</span><span" + (r.strong ? " class='amt'" : "") + ">" + esc(r.value) + "</span></div>"),
      "</body></html>"
    ].join("");
    w.document.write(html);
    w.document.close();
    w.focus();
    w.print();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader><DialogTitle>{t.receipt.title}</DialogTitle></DialogHeader>
        <div className="grid gap-3">
          <div className="flex items-center justify-between rounded-xl bg-secondary/50 px-4 py-3">
            <span className="text-xs font-bold tracking-wide text-primary uppercase">{t.receipt.title}</span>
            <span className="text-xs text-muted-foreground">{date}</span>
          </div>
          {rows.map((r) => <Row key={r.label} label={r.label} value={r.value} strong={r.strong} />)}
        </div>
        <DialogFooter>
          <DialogClose asChild><Button variant="outline">{t.admin.cancel}</Button></DialogClose>
          <Button onClick={print} className="gap-2">{t.receipt.print}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, value, strong }) {
  return (
    <div className="flex items-center justify-between text-sm border-b border-dashed border-border pb-2">
      <span className="text-muted-foreground">{label}</span>
      <span className={strong ? "font-bold" : "font-medium"}>{value}</span>
    </div>
  );
}